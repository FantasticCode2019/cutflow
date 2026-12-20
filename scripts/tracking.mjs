// Exercise the real editor and FFmpeg with a local model stub. No network access.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-跟踪-'))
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
const calls = () => app.evaluate(() => globalThis.trackingCalls)
try {
  await copyFile(resolve('samples/real_city.mp4'), source)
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
      CUTFLOW_LLM_MODEL: 'tracking-fixture',
      CUTFLOW_LLM_URL: 'https://tracking.invalid/v1',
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
    if (!process.env.CUTFLOW_TRACKING_SHOT) win.hide()
    dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
    dialog.showSaveDialog = async () => ({ filePath: file, canceled: false })
    dialog.showMessageBoxSync = () => 1
    globalThis.trackingCalls = []
    globalThis.trackingMode = 'deny'
    dialog.showMessageBox = async (_, options) => {
      if (!options.buttons.includes('确认发送')) return { response: 1 }
      if (!options.message.includes('智能跟踪')) throw Error('wrong consent task')
      globalThis.trackingCalls.push('ask')
      return { response: globalThis.trackingMode === 'deny' ? 0 : 1 }
    }
    globalThis.fetch = async (url, req) => {
      const { model, messages } = JSON.parse(req.body)
      if (
        String(url) !== 'https://tracking.invalid/v1/chat/completions' ||
        model !== 'tracking-fixture' ||
        req.headers.get('Authorization') !== 'Bearer fixture-key' ||
        /private-|fixture-key|\.mp4/.test(req.body)
      )
        throw Error('Unexpected model or leaked project data')
      const [text, ...images] = messages[1].content
      const { frames, subject } = JSON.parse(text.text)
      if (
        subject !== '亮灯的大楼' ||
        frames.length > 8 ||
        frames.length < 2 ||
        images.length !== frames.length ||
        images.some((image) => !image.image_url.url.startsWith('data:image/jpeg;base64,'))
      )
        throw Error('Unexpected subject or thumbnails')
      globalThis.trackingCalls.push('model')
      const centers = frames.map(({ id }, i) => ({ id, x: 48 + (i * 20) / 7, y: 50 }))
      if (globalThis.trackingMode === 'missing') {
        centers[3] = { id: 4, x: null, y: null }
        centers[6] = { id: 7, x: null, y: null }
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify({ centers }) } }] })
    }
  }, file)
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 1024, height: 640 })
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.video-lane .clip').first().waitFor()
  const modal = page.locator('dialog:has(.tracking-editor)')
  const slider = modal.getByLabel('片段时间')
  const manual = modal.locator('.tracking-strip button[data-auto=false]')
  const auto = modal.locator('.tracking-strip button[data-auto=true]')
  const gaps = modal.getByRole('button', { name: /^复核区间/ })
  const clickIn = (name) => modal.getByRole('button', { name, exact: true }).click()
  const preview = page.locator('.tracking-preview [data-mask=mosaic]')
  const moveTo = async (x, y) => {
    const b = await modal.locator('.tracking-stage').boundingBox()
    await page.mouse.click(b.x + x * b.width, b.y + y * b.height)
  }
  const shot = async (suffix) => {
    if (process.env.CUTFLOW_TRACKING_SHOT)
      await page.screenshot({ path: process.env.CUTFLOW_TRACKING_SHOT + suffix + '.png', scale: 'css' })
  }
  const checkLayout = async () => {
    assert(
      await modal.evaluate((e) => {
        const b = e.getBoundingClientRect()
        return (
          b.top >= 0 &&
          b.bottom <= innerHeight &&
          e.scrollWidth <= e.clientWidth &&
          e.scrollHeight <= e.clientHeight
        )
      }),
      'Tracking must fit the compact window',
    )
  }
  await click('跟踪打码')
  await page.waitForFunction(() => document.querySelector('.tracking-stage video')?.readyState >= 2)
  await clickIn('播放片段')
  await page.waitForFunction(() => document.querySelector('.tracking-stage video').currentTime > 0.12)
  await clickIn('暂停片段')
  await slider.press('Home')
  await slider.press('ArrowRight')
  assert(Math.abs(Number(await slider.inputValue()) - 1 / 30) < 0.001)
  await slider.press('Home')
  await clickIn('局部模糊')
  await modal.getByLabel('模糊强度', { exact: true }).fill('14')
  await clickIn('马赛克')
  await modal.getByLabel('区域宽度（%）', { exact: true }).fill('18')
  await modal.getByLabel('区域高度（%）', { exact: true }).fill('34')
  await moveTo(0.27, 0.43)
  await manual.waitFor()
  const b = await modal.locator('.tracking-box').boundingBox()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width * 1.55, b.y + b.height / 2, { steps: 8 })
  await page.mouse.up()
  const first = Number(await modal.getByLabel('水平（%）').inputValue())
  assert(Math.abs(first - 46) < 1)
  await modal.getByLabel('跟踪主体').fill('亮灯的大楼')
  await clickIn('智能跟踪')
  await modal.getByRole('alert').filter({ hasText: '已取消发送' }).waitFor()
  assert.deepEqual(await calls(), ['ask'])
  await app.evaluate(() => {
    globalThis.trackingMode = 'missing'
  })
  await clickIn('智能跟踪')
  await modal.getByRole('alert').filter({ hasText: '部分画面未找到' }).waitFor()
  assert.equal(await manual.count(), 1)
  assert.equal(await auto.count(), 0)
  assert.equal(await gaps.count(), 2)
  await gaps.last().click()
  assert(Math.abs(Number(await slider.inputValue()) - 4.15) < 0.02)
  await gaps.first().click()
  const missingAt = Number(await slider.inputValue())
  assert(Math.abs(missingAt - 2.07) < 0.02)
  assert(await slider.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('ArrowRight')
  assert(Math.abs(Number(await slider.inputValue()) - (Math.floor(missingAt * 30) + 1) / 30) < 0.001)
  await page.keyboard.press('ArrowLeft')
  assert(Math.abs(Number(await slider.inputValue()) - Math.floor(missingAt * 30) / 30) < 0.001)
  await checkLayout()
  await page.waitForFunction(() => !document.querySelector('.tracking-stage video').seeking)
  await shot('-gap')
  await clickIn('添加关键帧')
  await manual.nth(1).waitFor()
  assert.equal(await gaps.count(), 2)
  await clickIn('删除关键帧')
  await clickIn('清除标记')
  assert.equal(await gaps.count(), 0)
  await slider.press('Home')
  await clickIn('智能跟踪')
  await gaps.first().waitFor()
  await app.evaluate(() => {
    globalThis.trackingMode = 'valid'
  })
  await clickIn('智能跟踪')
  await auto.nth(6).waitFor()
  assert.equal(await gaps.count(), 0)
  await clickIn('撤销建议')
  await auto.first().waitFor({ state: 'detached' })
  await clickIn('智能跟踪')
  await auto.nth(6).waitFor()
  assert.deepEqual(await calls(), ['ask', 'ask', 'model', 'ask', 'model', 'ask', 'model', 'ask', 'model'])
  assert.equal(await manual.count(), 1)
  await checkLayout()
  await shot('-mask')
  await clickIn('应用跟踪')
  await preview.waitFor()
  await click('撤销 ⌘/Ctrl Z')
  await preview.waitFor({ state: 'detached' })
  await click('重做 ⌘/Ctrl ⇧ Z')
  await preview.waitFor()
  await click('锁定效果轨')
  await click('跟踪打码')
  await page.getByText(/效果轨已锁定/).waitFor()
  assert.equal(await modal.count(), 0)
  await click('解锁效果轨')
  await page.locator('.cue.effect-effect').first().dblclick()
  await auto.nth(6).waitFor()
  await clickIn('下一关键帧')
  await clickIn('改为手动')
  await manual.nth(1).waitFor()
  await clickIn('取消')
  await click('贴纸')
  await click('添加贴纸 心跳')
  await click('贴纸跟随')
  await modal.locator('canvas.gif-preview').waitFor()
  await modal.getByLabel('跟踪主体').fill('亮灯的大楼')
  await clickIn('智能跟踪')
  await auto.nth(5).waitFor()
  await shot('-gif')
  await clickIn('应用跟踪')
  await modal.waitFor({ state: 'detached' })
  await click('添加贴纸 星星')
  await click('贴纸跟随')
  await modal.locator('.tracking-sticker img').waitFor()
  await slider.press('Home')
  await moveTo(0.19, 0.24)
  await slider.press('End')
  await moveTo(0.79, 0.24)
  await manual.nth(1).waitFor()
  await clickIn('应用跟踪')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.version, 10)
  const effect = saved.operations.find((o) => o.tracking)
  assert.equal(effect.tracking.keys[0].x, first)
  assert.equal(effect.tracking.keys.length, 8)
  assert.equal(effect.params.width, 18)
  const stickers = saved.operations.filter((o) => o.layer?.sticker)
  assert.equal(stickers.length, 2)
  assert(stickers[0].layer.keys.every((k) => k.auto))
  assert.equal(stickers[1].layer.keys.length, 2)
  await click('新建工程')
  await preview.waitFor({ state: 'detached' })
  await click('打开工程 ⌘/Ctrl O')
  await preview.waitFor()
  await page.locator('.preview-layer canvas.gif-preview').waitFor()
  await page.locator('.preview-layer img').waitFor()
  const output = join(dir, '跟踪.mp4')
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
      ['-v', 'error', '-show_entries', 'stream=width,height,duration', '-of', 'json', output],
      { encoding: 'utf8' },
    ),
  )
  const video = info.streams.find((s) => s.width)
  assert(video.width === 1280 && video.height === 720 && Math.abs(Number(video.duration) - 4.9167) < 0.06)
  assert.deepEqual(errors, [])
  console.log(
    'Tracking passed · lock, consent, missing targets, corrections, undo, PNG, GIF, reopen and export',
  )
} catch (err) {
  if (page && process.env.CUTFLOW_TRACKING_SHOT)
    await page
      .screenshot({ path: process.env.CUTFLOW_TRACKING_SHOT + '-error.png', scale: 'css', timeout: 2000 })
      .catch(() => {})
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
