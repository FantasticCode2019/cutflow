import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'cutflow-caption-style-'))
const source = join(root, 'original.mp4')
const subtitles = join(root, 'speakers.vtt')
const initial = join(root, 'initial.cutflow')
const saved = join(root, 'styled.cutflow')
const desktop = join(root, 'desktop.mp4')
const headless = join(root, 'cli.mp4')
const profile = join(root, 'profile')
const config = join(root, 'test.env')
const executablePath = process.env.CUTFLOW_APP
const cli = process.env.CUTFLOW_CLI
const ff = (...args) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', ...args])
function invoke(...args) {
  const data = execFileSync(
    cli ? resolve(cli) : process.execPath,
    [...(cli ? [] : ['--import', 'tsx', 'src/cli/main.ts']), ...args, '--config', config, '--json'],
    { encoding: 'utf8', timeout: 90000 },
  )
  const { ok, result } = JSON.parse(data)
  assert(ok)
  return result
}

// Check identical text on three separate cues. Speaker A gets a red title
// in the upper left, while B keeps the original white subtitle near the bottom.
function verify(file) {
  for (const second of [0.5, 1.5, 2.5]) {
    const frame = ff(
      '-ss',
      String(second),
      '-i',
      file,
      '-frames:v',
      '1',
      '-vf',
      'scale=640:360',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    )
    assert.equal(frame.length, 640 * 360 * 3)
    let red = 0,
      white = 0
    for (let i = 0; i < frame.length; i += 3) {
      const [r, g, b] = [frame[i], frame[i + 1], frame[i + 2]]
      const x = (i / 3) % 640,
        y = Math.floor(i / 3 / 640)
      if (r > 145 && g < 90 && b < 90 && x < 315 && y < 150) red++
      if (Math.min(r, g, b) > 160 && y > 260) white++
    }
    assert(
      second === 1.5 ? white > 30 && !red : red > 80 && !white,
      JSON.stringify({ file, second, red, white }),
    )
  }
}

let app
try {
  await writeFile(config, 'CUTFLOW_LLM_MODE=off\nCUTFLOW_ASR_MODE=off\n')
  await writeFile(
    subtitles,
    [
      'WEBVTT',
      '00:00.000 --> 00:00.900\n<v 甲>ABC',
      '00:01.000 --> 00:01.900\n<v 乙>ABC',
      '00:02.000 --> 00:02.900\n<v 甲>ABC',
    ].join('\n\n'),
  )
  ff('-f', 'lavfi', '-i', 'color=black:s=640x360:r=30:d=3', '-c:v', 'libx264', source)
  invoke('create', initial, source)
  invoke('import-srt', initial, subtitles)
  app = await electron.launch({
    executablePath,
    args: ['--mute-audio', '--user-data-dir=' + profile, ...(executablePath ? [] : [resolve('.')])],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { initial, desktop, saved }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1060, 700)
      win.webContents.setBackgroundThrottling(false)
      if (!process.env.CUTFLOW_CAPTION_SCREENSHOT) win.hide()
      dialog.showOpenDialog = async () => ({ filePaths: [initial] })
      const outputs = [saved, desktop]
      dialog.showSaveDialog = async () => ({ filePath: outputs.shift() })
      dialog.showMessageBoxSync = () => 1
    },
    { initial, desktop, saved },
  )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).first().press('Enter')
  const field = (name) => page.locator('dialog').getByLabel(name, { exact: true })
  const edit = async (index) => {
    await button('修改语句和字幕').nth(index).press('Enter')
    await page.locator('.caption-stage canvas').waitFor()
  }
  const canvas = page.locator('.caption-stage canvas')
  const png = (el) => el.evaluate((c) => c.toDataURL())
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.clip').first().waitFor()
  await click('逐字稿')
  await edit(0)
  const original = await png(canvas)
  await field('字幕预设').selectOption({ label: '醒目大字' })
  await field('字体').selectOption('mono')
  await field('文字颜色').fill('#ff2020')
  await field('背景不透明度').press('End')
  await field('安全区').press('ArrowRight')
  const b = await canvas.boundingBox()
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width * 0.34, b.y + b.height * 0.26, { steps: 8 })
  await page.mouse.up()
  assert(Math.abs(Number(await field('水平位置').inputValue()) - 34) < 1)
  assert(Math.abs(Number(await field('垂直位置').inputValue()) - 26) < 1)
  const styled = await png(canvas)
  assert(styled !== original)
  await field('字幕预设名称').fill('主持人红字')
  await click('保存预设')
  await field('样式应用到').selectOption('speaker')
  const checkSize = async () => {
    const bounds = await page.locator('dialog').evaluate((el) => ({
      window: [innerWidth, innerHeight],
      width: el.clientWidth,
      height: el.clientHeight,
      contentWidth: el.scrollWidth,
      contentHeight: el.scrollHeight,
    }))
    assert(
      bounds.width >= bounds.contentWidth && bounds.height >= bounds.contentHeight,
      'Subtitle editor must fit the minimum window ' + JSON.stringify(bounds),
    )
  }
  await checkSize()
  await page.setViewportSize({ width: 1024, height: 640 })
  await checkSize()
  await page.setViewportSize({ width: 1060, height: 700 })
  if (process.env.CUTFLOW_CAPTION_SCREENSHOT)
    await page.screenshot({ path: process.env.CUTFLOW_CAPTION_SCREENSHOT, scale: 'css' })
  await click('保存修改')
  const preview = page.locator('.screen > canvas')
  assert((await png(preview)) === styled, 'Quick preview must match the editor canvas')
  await edit(2)
  assert.equal(await field('文字颜色').inputValue(), '#ff2020')
  await click('取消')
  await click('撤销 ⌘/Ctrl Z')
  await edit(2)
  assert.equal(await field('字幕预设').inputValue(), 'default')
  await click('取消')
  await click('重做 ⌘/Ctrl ⇧ Z')
  await edit(1)
  assert.equal(await field('字幕预设').inputValue(), 'default')
  await field('字幕预设').selectOption({ label: '主持人红字' })
  assert((await png(canvas)) === styled)
  await click('保存修改')
  await click('撤销 ⌘/Ctrl Z')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  assert.equal(JSON.parse(await readFile(saved, 'utf8')).version, 7)
  const {
    timeline: { captions },
  } = invoke('info', saved, '--full')
  assert.deepEqual(
    captions.map((c) => c.captionStyle?.color),
    ['#ff2020', undefined, '#ff2020'],
  )
  assert.deepEqual(captions[0].captionStyle, captions[2].captionStyle)

  await click('合成预览')
  await page.waitForFunction(
    () => {
      const error = document.querySelector('.proof .error')
      if (error) throw Error(error.textContent)
      return document.querySelector('.proof video')?.readyState >= 2
    },
    undefined,
    { timeout: 90000 },
  )
  const dir = join(profile, 'proofs-v1')
  const proofs = (await readdir(dir)).filter((name) => name.endsWith('.mp4'))
  assert.equal(proofs.length, 1)
  verify(join(dir, proofs[0]))
  await click('返回编辑')
  await click('导出')
  await page.locator('dialog').getByLabel('画面尺寸').first().selectOption('720')
  await click('选择位置并导出')
  await page.waitForFunction(
    () => {
      const error = document.querySelector('.delivery .error')
      if (error) throw Error(error.textContent)
      return !document.querySelector('.delivery')
    },
    undefined,
    { timeout: 90000 },
  )
  verify(desktop)
  invoke('export', saved, '-o', headless, '--height', '720')
  verify(headless)
  invoke(
    'edit',
    saved,
    '--steps',
    JSON.stringify([{ kind: 'caption-style', id: captions[0].id, scope: 'all', captionStyle: { size: 88 } }]),
  )
  assert(invoke('info', saved, '--full').timeline.captions.every((c) => c.captionStyle.size === 88))
  assert.deepEqual(errors, [])
  console.log(
    'Caption drag, presets, speaker scope, undo, project persistence and proof / MP4 / CLI pixels passed.',
  )
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
