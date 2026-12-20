// Exercise the real editor and FFmpeg with a local model stub. No network access.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-构图-'))
const file = join(dir, '跟随.cutflow')
const source = join(dir, 'private-source.mp4')
const executablePath = process.env.CUTFLOW_APP
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^CUTFLOW_(ASR|LLM|WHISPER)_/.test(k)),
)
const errors = []
let app, page
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const click = (name) => button(name).click()
const calls = () => app.evaluate(() => globalThis.reframeCalls)
try {
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x223b60:s=640x360:r=30:d=4,drawbox=x=86:y=75:w=84:h=210:t=fill:c=0xed754d,drawbox=x=470:y=75:w=84:h=210:t=fill:c=0xfcc64c',
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:sample_rate=48000:d=4',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    source,
  ])
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      revision: 0,
      name: 'private-project',
      ratio: '16:9',
      assets: [{ id: 'source', path: source }],
      sequence: ['source'],
      operations: [],
    }),
  )
  app = await electron.launch({
    executablePath,
    env: {
      ...env,
      CUTFLOW_LLM_MODE: 'remote',
      CUTFLOW_LLM_MODEL: 'reframe-fixture',
      CUTFLOW_LLM_URL: 'https://reframe.invalid/v1',
      CUTFLOW_LLM_KEY: 'fixture-key',
    },
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  page = await app.firstWindow()
  await app.evaluate(({ dialog, BrowserWindow }, file) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(1060, 700)
    win.webContents.setBackgroundThrottling(false)
    win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
    if (!process.env.CUTFLOW_REFRAME_SHOT) win.hide()
    dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
    dialog.showSaveDialog = async () => ({ filePath: file, canceled: false })
    dialog.showMessageBoxSync = () => 1
    globalThis.reframeCalls = []
    globalThis.reframeMode = 'deny'
    dialog.showMessageBox = async (_, options) => {
      if (!options.buttons.includes('确认发送')) return { response: 1 }
      if (!options.message.includes('竖版智能构图')) throw Error('wrong consent task')
      globalThis.reframeCalls.push('ask')
      return { response: globalThis.reframeMode === 'deny' ? 0 : 1 }
    }
    globalThis.fetch = async (url, req) => {
      const { model, messages } = JSON.parse(req.body)
      if (
        String(url) !== 'https://reframe.invalid/v1/chat/completions' ||
        model !== 'reframe-fixture' ||
        req.headers.get('Authorization') !== 'Bearer fixture-key' ||
        /private-|fixture-key|\.mp4/.test(req.body)
      )
        throw Error('Unexpected model or leaked project data')
      const [text, ...images] = messages[1].content
      const { frames, subject } = JSON.parse(text.text)
      if (
        subject !== '橙色方块' ||
        frames.length !== 8 ||
        images.length !== 8 ||
        images.some((image) => !image.image_url.url.startsWith('data:image/jpeg;base64,'))
      )
        throw Error('Unexpected subject or thumbnails')
      globalThis.reframeCalls.push('model')
      const centers = frames.map(({ id }, i) => ({ id, x: 30 + (i * 50) / 7, y: 50 }))
      return Response.json({ choices: [{ message: { content: JSON.stringify({ centers }) } }] })
    }
  }, file)
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1024, height: 640 })
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.video-lane .clip').first().waitFor()
  const ratio = page.getByLabel('画面比例')
  const modal = page.locator('dialog:has(.reframe-editor)')
  const slider = modal.getByLabel('片段时间')
  const manual = modal.locator('.reframe-strip button[data-auto=false]')
  const auto = modal.locator('.reframe-strip button[data-auto=true]')
  const preview = () =>
    page.waitForFunction(() =>
      [...document.querySelectorAll('.screen > video')].some(
        (v) => v.style.objectFit === 'cover' && v.style.objectPosition,
      ),
    )
  await click('锁定视频轨')
  await click('竖版构图')
  await page.getByText('视频轨已锁定，请先解锁', { exact: true }).waitFor()
  assert.equal(await modal.count(), 0)
  assert.deepEqual(await calls(), [])
  await click('解锁视频轨')
  const clips = page.locator('.video-lane .clip')
  const track = await clips.first().boundingBox()
  const width = Math.min(track.width, (await page.locator('.scrubber').boundingBox()).width)
  await page.mouse.move(track.x + width * 0.2, track.y + track.height * 0.6)
  await page.mouse.down()
  await page.mouse.move(track.x + width * 0.7, track.y + track.height * 0.6, { steps: 10 })
  await page.mouse.up()
  await button('取消选区').waitFor()
  await click('竖版构图')
  await modal.getByText('选区原画面').waitFor()
  const seconds = Number(await slider.getAttribute('max'))
  assert(seconds > 0 && seconds < 3)
  await modal.getByLabel('水平中心（%）').fill('28')
  await click('重置')
  assert.equal(await modal.getByLabel('水平中心（%）').inputValue(), '50')
  await modal.getByLabel('切换到 9:16').uncheck()
  await click('应用构图')
  await clips.nth(2).waitFor()
  assert.equal(await ratio.inputValue(), '16:9')
  await click('撤销 ⌘/Ctrl Z')
  await clips.nth(1).waitFor({ state: 'detached' })
  await click('竖版构图')
  await page.waitForFunction(() => document.querySelector('.reframe-source video')?.readyState >= 2)
  await slider.press('Home')
  await click('播放片段')
  await page.waitForFunction(() => document.querySelector('.reframe-source video').currentTime > 0.1)
  await click('暂停片段')
  await slider.press('Home')
  await slider.press('ArrowRight')
  assert(Math.abs(+(await slider.inputValue()) - 1 / 30) < 0.001)
  await slider.press('Home')
  const box = await modal.locator('.reframe-source').boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.2, y, { steps: 6 })
  await page.mouse.up()
  assert(Math.abs(+(await modal.getByLabel('水平中心（%）').inputValue()) - 20) < 1)
  assert(await modal.getByLabel('垂直中心（%）').isDisabled())
  await click('添加关键帧')
  await manual.waitFor()
  await modal.getByLabel('跟随主体').fill('橙色方块')
  await click('智能跟随')
  await modal.getByRole('alert').filter({ hasText: '已取消发送' }).waitFor()
  assert.deepEqual(await calls(), ['ask'])
  await app.evaluate(() => {
    globalThis.reframeMode = 'allow'
  })
  await click('智能跟随')
  await auto.nth(6).waitFor()
  await click('撤销建议')
  assert.equal(await auto.count(), 0)
  await manual.waitFor()
  await click('智能跟随')
  await auto.nth(6).waitFor()
  assert.deepEqual(await calls(), ['ask', 'ask', 'model', 'ask', 'model'])
  assert.equal(await manual.count(), 1)
  await click('下一关键帧')
  assert(+(await slider.inputValue()) > 0)
  await click('上一关键帧')
  assert.equal(+(await slider.inputValue()), 0)
  assert(
    await modal.evaluate((e) => {
      const b = e.getBoundingClientRect()
      return b.top >= 0 && b.bottom <= innerHeight && e.scrollWidth <= e.clientWidth
    }),
    'Compact modal overflow',
  )
  if (process.env.CUTFLOW_REFRAME_SHOT)
    await page.screenshot({ path: process.env.CUTFLOW_REFRAME_SHOT, scale: 'css' })
  await click('应用构图')
  await preview()
  assert.equal(await ratio.inputValue(), '9:16')
  await click('撤销 ⌘/Ctrl Z')
  assert.equal(await ratio.inputValue(), '16:9')
  await click('重做 ⌘/Ctrl ⇧ Z')
  await preview()
  await ratio.selectOption('16:9')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.screen > video')].every(
      (v) => !v.style.objectFit && !v.style.objectPosition,
    ),
  )
  await ratio.selectOption('9:16')
  await preview()
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.version, 9)
  const keys = saved.operations.find((op) => op.kind === 'reframe').reframe.keys
  assert.equal(keys.length, 8)
  assert(!keys[0].auto && Math.abs(keys[0].x - 20) < 1)
  assert.equal(keys.at(-1).x, 80)
  await click('新建工程')
  await page.locator('.video-lane .clip').first().waitFor({ state: 'detached' })
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.video-lane .clip').first().waitFor()
  await preview()
  await click('竖版构图')
  await auto.nth(6).waitFor()
  await click('移除构图')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.screen > video')].every((v) => !v.style.objectFit),
  )
  await click('撤销 ⌘/Ctrl Z')
  await preview()
  const output = join(dir, '跟随.mp4')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ filePath })
  }, output)
  await click('导出')
  await page.getByLabel('画面尺寸').selectOption('720')
  await click('选择位置并导出')
  await page.getByText(/已导出至/).waitFor({ timeout: 90000 })
  const info = JSON.parse(
    execFileSync(
      process.env.CUTFLOW_FFPROBE || 'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type,duration,width,height', '-of', 'json', output],
      { encoding: 'utf8' },
    ),
  )
  assert.deepEqual(info.streams.map((s) => s.codec_type).sort(), ['audio', 'video'])
  for (const s of info.streams) assert(Math.abs(Number(s.duration) - 4) < 0.08, JSON.stringify(s))
  const video = info.streams.find((s) => s.codec_type === 'video')
  assert(Math.abs(video.width - (video.height * 9) / 16) <= 1)
  const pixel = (at) =>
    execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
      '-v',
      'error',
      '-ss',
      String(at),
      '-i',
      output,
      '-frames:v',
      '1',
      '-vf',
      'crop=10:10,scale=1:1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    ])
  const start = pixel(0),
    last = pixel(3.96)
  assert(start[0] > 180 && start[1] < 150, 'first frame should be orange ' + Array.from(start))
  assert(last[0] > 180 && last[1] > 155, 'last frame should be yellow ' + Array.from(last))
  assert.deepEqual(errors, [])
  console.log(
    'Reframe passed · drag, consent, manual keys, review, undo, reopen, preview and 9:16 export pixels',
  )
} catch (err) {
  if (page)
    console.error(
      err,
      await page
        .locator('dialog[open], .toast')
        .allInnerTexts()
        .catch(() => []),
      errors,
    )
  throw err
} finally {
  try {
    await app?.close()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
