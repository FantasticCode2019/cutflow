// Exercise imports, native GIF decoding, the sticker inspector and project round-trip.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = await mkdtemp(join(tmpdir(), 'cutflow-贴纸-'))
const initial = join(root, '命令行 初剪.cutflow')
const saved = join(root, '桌面 精剪.cutflow')
const config = join(root, 'cutflow.env')
const executablePath = process.env.CUTFLOW_APP
const cli = process.env.CUTFLOW_CLI
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CUTFLOW_')))
const invoke = (...args) => {
  const output = execFileSync(
    cli ? resolve(cli) : process.execPath,
    [...(cli ? [] : [resolve('dist/cli.cjs')]), ...args, '--config', config, '--json'],
    { env, cwd: root, encoding: 'utf8', timeout: 90000 },
  )
  const { ok, result } = JSON.parse(output)
  assert.equal(ok, true)
  return result
}
const info = (file) => invoke('info', file, '--full')
let app
try {
  await writeFile(config, 'CUTFLOW_LLM_MODE=off\nCUTFLOW_ASR_MODE=off\n')
  invoke('create', initial, resolve('samples/veo_sea.mp4'), '--fps', '24')
  const before = info(initial)
  app = await electron.launch({
    executablePath,
    args: ['--mute-audio', '--user-data-dir=' + root, ...(executablePath ? [] : [resolve('.')])],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { initial, saved, stickers }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 800)
      let opens = 0
      dialog.showOpenDialog = async (_, options) => ({
        canceled: false,
        filePaths: options.title === '导入贴纸' ? stickers : [opens++ ? saved : initial],
      })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved })
      dialog.showMessageBoxSync = () => 1
    },
    {
      initial,
      saved,
      stickers: ['heart.gif', 'star.png'].map((file) => resolve('resources/stickers', file)),
    },
  )
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const field = (name) => page.getByLabel(name, { exact: true })
  const set = async (name, value) => {
    await field(name).fill(String(value))
    await field(name).press('Enter')
  }
  const frame = (n) => page.locator('.preview-layer canvas.gif-preview[data-gif-frame="' + n + '"]').waitFor()
  const png = () => page.waitForFunction(() => document.querySelector('.preview-layer img')?.naturalWidth > 0)
  const blocks = page.locator('.layer-block')
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.clip').first().waitFor()
  await click('贴纸')
  await button('添加贴纸 心跳').waitFor()
  await button('添加贴纸 闪闪发光').hover()
  await click('收藏 闪闪发光')
  await click('导入贴纸')
  await button('添加贴纸 heart.gif').waitFor()
  await button('添加贴纸 star.png').waitFor()
  await click('导入贴纸')
  await page.getByText('贴纸已在当前工程中', { exact: true }).waitFor()
  await click('动态')
  assert.equal(await button('添加贴纸 star.png').count(), 0)
  await click('添加贴纸 heart.gif')
  await frame(0)
  const canvas = page.locator('.preview-layer canvas.gif-preview')
  const coverage = () =>
    canvas.evaluate((el) => {
      const pixels = el.getContext('2d').getImageData(0, 0, el.width, el.height).data
      let clear = 0,
        opaque = 0
      for (let i = 3; i < pixels.length; i += 4) {
        if (!pixels[i]) clear++
        if (pixels[i] === 255) opaque++
      }
      return { clear, opaque }
    })
  const alpha = await coverage()
  assert(alpha.clear && alpha.opaque)
  await set('时长', 6)
  await set('水平', 25)
  // 37.5% of 6 seconds is 2.25s, frame 5 of the one-second looping heart.
  const seek = field('叠加画面播放位置')
  await seek.fill('0.375')
  await frame(5)
  assert.notEqual((await coverage()).opaque, alpha.opaque)
  await page.waitForTimeout(150)
  assert.equal(await canvas.getAttribute('data-gif-frame'), '5')
  await click('播放 Space')
  await page.waitForFunction(() => {
    const index = document.querySelector('canvas.gif-preview')?.dataset.gifFrame
    return index !== undefined && index !== '5'
  })
  await click('暂停 Space')
  await seek.fill('0')
  await frame(0)
  await click('静态')
  await click('添加贴纸 star.png')
  await png()
  await set('时长', 6)
  await set('水平', 75)
  assert.equal(await page.locator('.video-lane .clip').count(), 1)
  assert.equal(await blocks.count(), 2)
  if (process.env.CUTFLOW_STICKER_SHOT)
    await page.screenshot({ path: process.env.CUTFLOW_STICKER_SHOT, scale: 'css' })
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  assert.equal(JSON.parse(await readFile(saved, 'utf8')).version, 6)
  await click('新建工程')
  await blocks.first().waitFor({ state: 'detached' })
  await click('打开工程 ⌘/Ctrl O')
  await blocks.nth(1).waitFor()
  await frame(0)
  await png()
  assert.deepEqual(await coverage(), alpha)
  const after = info(saved)
  assert.equal(after.assets.length, before.assets.length + 2)
  assert.equal(after.assets.filter((a) => a.role === 'sticker').length, 2)
  await page.locator('.primary.export').click()
  await page.locator('.delivery-body > label > select').first().selectOption('batch')
  const sources = page.locator('.batch-sources')
  const checked = sources.locator('input:checked')
  assert.equal(await checked.count(), 1)
  await sources.getByRole('button', { name: '全选' }).click()
  assert.equal(await checked.count(), 3)
  await sources.getByRole('button', { name: '排除贴纸' }).click()
  assert.equal(await checked.count(), 1)
  await click('取消')
  assert.equal(after.duration, before.duration)
  assert.equal(after.sequence.length, 1)
  assert.equal(after.assets.find((a) => a.id === after.sequence[0]).name, 'veo_sea.mp4')
  assert.deepEqual(
    after.timeline.overlays.map((o) => [o.layer.sticker, o.layer.track, o.layer.x, o.end]),
    [
      [true, 1, 25, 6],
      [true, 2, 75, 6],
    ],
  )
  const movie = join(root, '贴纸 选区.mp4')
  invoke('export', saved, '-o', movie, '--height', '720', '--start', '5', '--end', '6')
  assert.equal(invoke('probe', movie)[0].duration, 1)
  const explicit = join(root, '指定用途.cutflow')
  invoke('create', explicit, resolve('resources/stickers/star.png'), '--role', 'sticker')
  const role = info(explicit)
  assert.equal(role.assets[0].role, 'sticker')
  assert.equal(role.sequence.length, 0)
  const batch = invoke('batch', saved, '-o', root, '--only', '@3', '--height', '720')
  const rendered = await readdir(batch.directory)
  assert.equal(rendered.length, 1)
  assert.match(rendered[0], /star.*\.mp4$/i)
  // Resolve the bundled GIF from the installed app, independent of the file picker.
  await click('贴纸')
  await click('最近')
  await button('添加贴纸 star.png').waitFor()
  await click('收藏')
  await click('添加贴纸 闪闪发光')
  await blocks.nth(2).waitFor()
  await page.locator('.preview-layer[data-track="3"] canvas[data-gif-frame="0"]').waitFor()
  const undo = async () => {
    await click('撤销 ⌘/Ctrl Z')
    await blocks.nth(2).waitFor({ state: 'detached' })
  }
  await undo()
  await click('最近')
  const star = button('添加贴纸 star.png')
  const screen = page.locator('.screen')
  const { width, height } = await screen.boundingBox()
  await star.dragTo(screen, { targetPosition: { x: width * 0.4, y: height * 0.3 } })
  await blocks.nth(2).waitFor()
  assert.ok(Math.abs(Number(await field('水平').inputValue()) - 40) < 1)
  assert.ok(Math.abs(Number(await field('垂直').inputValue()) - 30) < 1)
  await undo()
  const rows = page.locator('.rows.content')
  const timeline = await rows.boundingBox()
  await star.dragTo(rows, { targetPosition: { x: timeline.width / 4, y: 12 } })
  await blocks.nth(2).waitFor()
  assert.ok(Math.abs(Number(await field('开始').inputValue()) - before.duration / 4) < 0.05)
  await undo()
  await click('全部')
  await page.getByPlaceholder('搜索贴纸').fill('心跳')
  assert.equal(await page.locator('.sticker-add').count(), 1)
  await click('添加贴纸 心跳')
  await blocks.nth(2).waitFor()
  await click('弹入')
  assert.ok(Number(await seek.inputValue()) > 0)
  await click('撤销 ⌘/Ctrl Z')
  await undo()
  assert.deepEqual(errors, [])
  console.log('Stickers passed: GIF alpha, seek, playback, PNG, v6 reopen, range export, favorites and drops')
} finally {
  try {
    await app?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
