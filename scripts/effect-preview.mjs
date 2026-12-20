import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFile, mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-effect-frame-'))
const file = join(dir, 'preview.cutflow')
const saved = join(dir, 'saved.cutflow')
const source = join(dir, 'grid.mp4')
const ffmpeg = (args, input) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args], { input })
const executablePath = process.env.CUTFLOW_APP
let app
try {
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=black:s=640x360:r=30:d=3,drawgrid=w=32:h=32:t=9:c=white',
    '-c:v',
    'libx264',
    source,
  ])
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      revision: 0,
      name: '草稿帧',
      ratio: '16:9',
      assets: [{ id: 'main', path: source }],
      sequence: ['main'],
      operations: [],
    }),
  )
  app = await electron.launch({
    executablePath,
    args: [
      '--user-data-dir=' + join(dir, 'profile'),
      '--disable-backgrounding-occluded-windows',
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(30_000)
  await app.evaluate(
    ({ dialog, BrowserWindow }, { file, saved }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1280, 800)
      win.webContents.setBackgroundThrottling(false)
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      dialog.showOpenDialog = async () => ({ filePaths: [file] })
      dialog.showSaveDialog = async () => ({ filePath: saved })
      dialog.showMessageBoxSync = () => 1
    },
    { file, saved },
  )

  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const panel = page.locator('.fx-studio')
  const field = (name, value) => panel.getByLabel(name, { exact: true }).fill(String(value))
  const preview = panel.locator('.effect-frame')
  const timings = []
  let previous = ''
  async function ready(label) {
    await page.waitForFunction((last) => {
      const el = document.querySelector('.effect-frame')
      const video = el?.querySelector('video')
      return (
        el?.dataset.state === 'error' ||
        (el?.dataset.state === 'ready' &&
          video?.currentSrc &&
          video.currentSrc !== last &&
          video.readyState >= 2)
      )
    }, previous)
    assert.equal(await preview.getAttribute('data-state'), 'ready', await preview.innerText())
    const result = await preview.evaluate((el) => {
      const v = el.querySelector('video')
      return {
        url: v.currentSrc,
        duration: v.duration,
        frame: Number(el.dataset.frame),
        waitMs: Number(el.dataset.waitMs),
        hit: el.dataset.hit === 'true',
      }
    })
    previous = result.url
    assert.ok(Math.abs(result.duration - 1 / 30) < 0.003)
    assert.ok(result.waitMs > 0 && result.waitMs < 20_000)
    timings.push({ label, frame: result.frame, waitMs: result.waitMs, hit: result.hit })
    return result
  }

  // Sample what Chromium actually presents, including the video and its CSS.
  async function pixels() {
    const image = await preview.locator('video').screenshot({ scale: 'css' })
    const bytes = ffmpeg(
      ['-i', 'pipe:0', '-vf', 'crop=96:96', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'],
      image,
    )
    return {
      mean: bytes.reduce((a, b) => a + b, 0) / bytes.length,
      spread: Math.max(...bytes) - Math.min(...bytes),
    }
  }

  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.video-lane .clip').first().waitFor()
  await click('效果')
  await click('基础调色')
  assert.equal((await ready('open')).frame, 0)
  await field('亮度', -1)
  await panel.locator('.effect-frame[data-state=hint]').waitFor()
  await field('亮度', 0.5)
  await field('亮度', -0.5)
  await ready('rapid edit')
  const dark = await pixels()
  await field('亮度', 0.5)
  await ready('lighter')
  const light = await pixels()
  assert.ok(light.mean - dark.mean > 85, JSON.stringify({ light, dark }))
  await field('亮度', -0.5)
  assert.equal((await ready('cached')).hit, true)
  await field('开始', 1.01)
  assert.equal((await ready('nearest visible')).frame, 31)
  assert.match(await preview.innerText(), /最近帧/)
  // Change only this disposable fixture, trigger a failed fingerprint check
  // and restore the identical bytes before retrying in the same editor.
  const length = (await stat(source)).size
  await appendFile(source, Buffer.from([0]))
  await field('亮度', 0.1)
  await panel.locator('.effect-frame[data-state=error]').waitFor()
  await truncate(source, length)
  await click('重试预览')
  await ready('retry')
  await click('LUT 调色')
  await panel.locator('.effect-frame[data-state=hint]').waitFor()
  await panel.locator('input[type=file]').setInputFiles({
    name: 'white.cube',
    mimeType: 'text/plain',
    buffer: Buffer.from('LUT_3D_SIZE 2\n' + '1 1 1\n'.repeat(8)),
  })
  await ready('LUT')
  assert.ok((await pixels()).mean > 230)
  for (const name of ['局部模糊', '马赛克']) {
    await click(name)
    await field('区域宽度 %', 70)
    await field('区域高度 %', 80)
    if (name === '局部模糊') await field('模糊强度', 40)
    else await field('像素块大小', 64)
    await ready(name)
    const values = await pixels()
    assert.ok(values.spread < 50 && values.mean > 60 && values.mean < 180, JSON.stringify({ name, values }))
  }
  if (process.env.CUTFLOW_EFFECT_SCREENSHOT)
    await page.screenshot({ path: process.env.CUTFLOW_EFFECT_SCREENSHOT, scale: 'css' })
  await click('应用效果')
  const applied = page.locator('.effects-lane button').filter({ hasText: '马赛克' }).first()
  await applied.dblclick()
  await ready('edit existing')
  await field('像素块大小', 20)
  await click('取消')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程').waitFor()
  const doc = JSON.parse(await readFile(saved, 'utf8'))
  assert.equal(doc.operations.length, 1)
  assert.equal(doc.operations[0].effect, 'mosaic')
  assert.equal(doc.operations[0].params.block, 64)
  assert.deepEqual(errors, [])
  console.log('Effect preview first-frame timings', JSON.stringify(timings))
} finally {
  await app?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
