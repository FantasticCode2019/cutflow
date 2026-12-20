import { waitForQueue } from './wait-for-queue.mjs'
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-encoding-'))
const source = join(dir, '片头.mp4')
const direct = join(dir, '成片.mp4')
const queued = join(dir, '后台.mp4')
const executablePath = process.env.CUTFLOW_APP

function verify(file, codec, width, height, rate, frames) {
  const { streams } = JSON.parse(
    execFileSync(
      process.env.CUTFLOW_FFPROBE || 'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,codec_tag_string,width,height,avg_frame_rate,nb_frames',
        '-of',
        'json',
        file,
      ],
      { encoding: 'utf8' },
    ),
  )
  const video = streams.find((s) => s.width)
  assert.equal(video.codec_name, codec)
  if (codec === 'hevc') assert.equal(video.codec_tag_string, 'hvc1')
  assert.equal(video.width, width)
  assert.equal(video.height, height)
  assert.equal(video.avg_frame_rate, rate)
  assert.equal(Number(video.nb_frames), frames)
  assert.ok(streams.some((s) => s.codec_name === 'aac'))
}

let app
try {
  // Keep the 4K encode short, even when testing a software-only build on CI.
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x180:r=30:d=0.4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=0.4',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    source,
  ])
  app = await electron.launch({
    executablePath,
    args: [
      '--disable-gpu',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { source, dir, outputs }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.setContentSize(1060, 700)
      if (!process.env.CUTFLOW_ENCODING_SCREENSHOT) win.hide()
      dialog.showOpenDialog = async (_, opts) => ({
        filePaths: [opts.properties.includes('openDirectory') ? dir : source],
      })
      dialog.showSaveDialog = async () => ({ filePath: outputs.shift() })
      dialog.showMessageBoxSync = () => 1
    },
    { source, dir, outputs: [direct, queued] },
  )

  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) =>
    page.getByRole('button', { name, exact: true, disabled: false }).first().press('Enter')
  const field = (name) => page.locator('dialog').getByLabel(name)
  const choose = (name, value) => field(name).first().selectOption(value)
  const summary = page.locator('.delivery-summary')
  async function invalid(pattern) {
    assert.match(await page.getByRole('alert').innerText(), pattern)
    assert.ok(await button('选择位置并导出').isDisabled())
    assert.ok(await button('加入后台队列').isDisabled())
  }
  async function render(action = '选择位置并导出') {
    const label = await summary.innerText()
    console.log('Starting', action, label)
    await click(action)
    await page
      .waitForFunction(
        () => {
          const error = document.querySelector('.delivery .error')
          if (error) throw Error(error.textContent)
          return !document.querySelector('.delivery')
        },
        undefined,
        { timeout: 120000, polling: 100 },
      )
      .catch(async (error) => {
        const files = await readdir(dir)
        const batch = files.find((file) => file.startsWith('Cutflow-'))
        console.error(
          'Export failed',
          await page.locator('dialog').allInnerTexts(),
          errors,
          files,
          batch && (await readdir(join(dir, batch), { recursive: true }).catch(() => [])),
        )
        throw error
      })
  }
  async function checkLayout() {
    const layout = await page.locator('dialog').evaluate((el) => {
      const box = el.getBoundingClientRect()
      const body = el.querySelector('.delivery-body')
      return {
        viewport: [innerWidth, innerHeight],
        top: box.top,
        bottom: box.bottom,
        dialog: [el.clientHeight, el.scrollHeight],
        width: [body.clientWidth, body.scrollWidth],
        height: [body.clientHeight, body.scrollHeight],
      }
    })
    assert.ok(
      layout.top >= 0 &&
        layout.bottom <= layout.viewport[1] &&
        [layout.dialog, layout.width, layout.height].every(([available, needed]) => available >= needed),
      'Export controls should fit the minimum window size ' + JSON.stringify(layout),
    )
  }

  await click('导入素材')
  await page.locator('.clip').first().waitFor()
  await click('合成预览')
  await choose('画面尺寸', '2160')
  await page.waitForFunction(
    () => {
      const error = document.querySelector('.proof .error')
      if (error) throw Error(error.textContent)
      return document.querySelector('.proof video')?.readyState >= 2
    },
    undefined,
    { timeout: 90000, polling: 100 },
  )
  assert.match(await page.locator('.proof footer').innerText(), /360p 预览 · 30 fps · 目标 3840 × 2160/)
  assert.equal(await page.locator('.proof video').evaluate((v) => v.videoHeight), 360)
  await click('返回编辑')

  await click('导出')
  assert.match(await summary.innerText(), /1920 × 1080 · 30 fps · H.264 · 高画质/)
  await choose('画面尺寸', '2160')
  const hardware = field('优先硬件编码')
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    assert.equal(await hardware.isChecked(), true)
    await hardware.press('Space')
    assert.doesNotMatch(await summary.innerText(), /硬件优先/)
    await hardware.press('Space')
    assert.match(await summary.innerText(), /硬件优先/)
  } else assert.equal(await hardware.count(), 0)
  await choose('帧率', 'custom')
  await field('自定义帧率').fill('35.5')
  await invalid(/整数帧率/)
  // Invalid video settings must not block a project-only export.
  await choose('导出内容', 'recipe')
  await page.locator('.recipe-review').waitFor()
  assert.ok(await button('选择位置并导出').isEnabled())
  assert.equal(await button('加入后台队列').count(), 0)
  await choose('导出内容', 'movie')
  await field('自定义帧率').fill('35')
  await choose('画质预设', 'standard')
  assert.match(await summary.innerText(), /3840 × 2160 · 35 fps · H.264 · 标准画质/)
  await checkLayout()
  await render()
  verify(direct, 'h264', 3840, 2160, '35/1', 14)

  await click('导出')
  await choose('视频编码', 'hevc')
  await choose('帧率', '29.97')
  await choose('码率模式', 'bitrate')
  const bitrate = field('目标视频码率（Mbps）')
  await bitrate.fill('3.55')
  await invalid(/最多一位小数/)
  await choose('平台模板', 'youtube')
  await choose('画面尺寸', '2160')
  await bitrate.fill('35')
  await checkLayout()
  if (process.env.CUTFLOW_ENCODING_SCREENSHOT) {
    await page.locator('.toast').waitFor({ state: 'detached' })
    await page.screenshot({ path: process.env.CUTFLOW_ENCODING_SCREENSHOT })
  }
  await choose('平台模板', 'current')
  await bitrate.fill('3.5')
  await choose('画面尺寸', '720')
  assert.match(await summary.innerText(), /1280 × 720 · 29.97 fps · HEVC · 目标 3.5 Mbps/)
  await checkLayout()
  await render('加入后台队列')
  await click('导出队列')
  await page.waitForFunction(
    () => {
      const item = document.querySelector('[data-queue-id]')
      if (item?.dataset.status === 'failed') throw Error(item.textContent)
      return item?.dataset.status === 'done'
    },
    undefined,
    { timeout: 120000, polling: 100 },
  )
  assert.match(await page.locator('.queue-info').innerText(), /29.97 fps · HEVC · 目标 3.5 Mbps/)
  verify(queued, 'hevc', 1280, 720, '30000/1001', 12)
  await click('继续剪辑')

  await click('导出')
  await choose('导出内容', 'batch')
  await choose('画面尺寸', '720')
  await choose('帧率', '59.94')
  await choose('画质预设', 'compact')
  await checkLayout()
  await page.setViewportSize({ width: 1024, height: 640 })
  await checkLayout()
  const name = page.locator('.batch-sources label span').first()
  assert.ok(await name.evaluate((el) => el.clientWidth >= el.scrollWidth), 'Show the short source filename')
  await page.setViewportSize({ width: 1060, height: 700 })
  await render()
  const folder = (await readdir(dir)).find((name) => name.startsWith('Cutflow-'))
  verify(join(dir, folder, '001-片头.mp4'), 'h264', 1280, 720, '60000/1001', 24)
  // Verify that both delivery paths use the same half-open output range.
  const clip = page.locator('.video-lane .clip').first()
  const bounds = await clip.boundingBox()
  await page.keyboard.down('Alt')
  await page.mouse.move(bounds.x + bounds.width * 0.22, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * 0.69, bounds.y + bounds.height / 2, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await page.locator('.selection').first().waitFor()
  for (const [rate, scale, action] of [
    ['29.97', '30000/1001', '选择位置并导出'],
    ['59.94', '60000/1001', '加入后台队列'],
  ]) {
    const file = join(dir, '选区' + rate + '.mp4')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ filePath })
    }, file)
    await click('导出')
    await choose('画面尺寸', '720')
    await choose('帧率', rate)
    const scope = page.locator('.delivery-scope select')
    assert.equal(await scope.inputValue(), 'all')
    await scope.selectOption('range')
    const count = Number((await page.locator('.delivery-scope small').innerText()).match(/(\d+) 帧/)[1])
    assert(count >= 5 && count <= 12)
    await render(action)
    if (action === '加入后台队列') {
      await waitForQueue(page, (jobs) =>
        jobs.some((item) => item.path === file && item.status === 'done' && item.selection?.length === 2),
      )
    }
    verify(file, 'h264', 1280, 720, scale, count)
  }
  console.log('Desktop selected interval at 29.97 and queued 59.94 fps passed')
  assert.deepEqual(errors, [])
  console.log('Desktop 4K reference preview, export validation, custom fps, HEVC queue and NTSC batch passed')
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
