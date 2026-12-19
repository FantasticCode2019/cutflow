// Open a real v4 project. Exercise group editing through pointer and keyboard
// controls, then reopen the edited document and inspect the stored media clocks.
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-精调-'))
const file = join(dir, '时间线.cutflow')
const executablePath = process.env.CUTFLOW_APP
const ff = (...args) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', ...args])
let app
try {
  const assets = []
  for (const [id, color] of [
    ['A', 'red'],
    ['B', 'green'],
    ['C', 'blue'],
  ]) {
    const path = join(dir, id + '.mp4')
    ff(
      '-f',
      'lavfi',
      '-i',
      'color=' + color + ':s=160x90:r=30:d=4',
      '-f',
      'lavfi',
      '-i',
      'sine=d=4',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      path,
    )
    assets.push({ id, path })
  }
  const audio = join(dir, '分离音频.flac')
  ff('-f', 'lavfi', '-i', 'sine=d=4', '-c:a', 'flac', audio)
  assets.push({ id: 'sound', path: audio, recording: true })
  const keys = [
    { time: 0, x: 20, y: 20, scale: 30 },
    { time: 1, x: 60, y: 70, scale: 40 },
  ]
  await writeFile(
    file,
    JSON.stringify({
      version: 4,
      revision: 0,
      name: '时间线',
      ratio: '16:9',
      sequence: ['A', 'B', 'C'],
      assets,
      ranges: [
        { in: 1, out: 3 },
        { in: 1, out: 3 },
        { in: 1, out: 3 },
      ],
      transcript: [{ id: 'words', start: 0.25, end: 1.25, text: '第一句' }],
      operations: [
        {
          id: 'cap',
          kind: 'caption',
          text: '第一句',
          cueId: 'words',
          start: 0.25,
          end: 1.25,
          status: 'applied',
        },
        {
          id: 'layer',
          kind: 'overlay',
          assetId: 'B',
          start: 0.25,
          end: 1.25,
          layer: { track: 1, x: 40, y: 40, scale: 35, rotation: 0, opacity: 100, keys },
          status: 'applied',
        },
        { id: 'mute', kind: 'volume', value: 0, start: 0, end: 2, status: 'applied' },
        {
          id: 'sound',
          kind: 'music',
          assetId: 'sound',
          start: 0,
          end: 2,
          detached: true,
          mediaOffset: 1,
          value: 1,
          status: 'applied',
        },
      ],
    }),
  )
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'session'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(14000)
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await app.evaluate(({ BrowserWindow, dialog }, file) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(1300, 840)
    win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
    dialog.showMessageBoxSync = () => 1
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
  }, file)
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const clips = page.locator('.video-lane .clip')
  const layer = page.locator('.layer-block[data-layer-id="layer"]')
  const caption = page.locator('.caption-lane .cue')
  const undo = () => click('撤销 ⌘/Ctrl Z')
  const order = async (names) =>
    page.waitForFunction(
      (names) =>
        [...document.querySelectorAll('.video-lane .clip > span')].map((x) => x.textContent[0]).join('') ===
        names,
      names,
    )
  const width = async (el) => (await el.boundingBox()).width
  const left = async (el) => (await el.boundingBox()).x
  const move = async (frames) => {
    await click('移动所选')
    if (frames) await page.getByLabel('调整帧数').fill(String(frames))
    await click('移动')
  }
  await click('打开工程 ⌘/Ctrl O')
  await order('ABC')
  const first = clips.nth(0),
    second = clips.nth(1),
    third = clips.nth(2)
  const original = await width(first)
  await click('锁定视频轨')
  assert.equal(await page.locator('[data-trim]').count(), 0)
  await click('解锁视频轨')
  await click('锁定字幕轨')
  await first.click()
  await third.click({ modifiers: ['Shift'] })
  assert.equal(await page.locator('.video-lane .active').count(), 2)
  await move()
  await page.getByText(/字幕轨已锁定/).waitFor()
  await order('ABC')
  assert(await button('撤销 ⌘/Ctrl Z').isDisabled())
  await click('解锁字幕轨')
  await page.getByText(/字幕轨已锁定/).waitFor({ state: 'detached' })
  // Releasing beside the grabbed third clip still needs to collect the first.
  await third.locator('[data-move]').hover()
  const anchor = await third.boundingBox()
  await page.mouse.down()
  await page.mouse.move(anchor.x + anchor.width - 3, anchor.y + anchor.height / 2, { steps: 6 })
  await page.mouse.up()
  await order('BAC')
  assert(Math.abs((await left(caption)) - (await left(second)) - original / 8) < 2)
  assert(Math.abs((await left(layer)) - (await left(caption))) < 1)
  assert(Math.abs((await left(page.locator('.music-lane.detached .cue'))) - (await left(second))) < 1)
  await undo()
  await order('ABC')
  await click('多选')
  await caption.click()
  await layer.click()
  assert.equal(await page.locator('.cue.active').count(), 2)
  const x = await left(caption)
  await move(15)
  assert(Math.abs((await left(caption)) - x - original / 4) < 2)
  assert(Math.abs((await left(layer)) - (await left(caption))) < 1)
  await undo()
  assert(Math.abs((await left(caption)) - x) < 1)
  await first.click()
  await click('精调边缘')
  await page.getByLabel('调整帧数').fill('15')
  await click('应用')
  assert((await width(first)) > original + 5)
  await undo()
  const drag = async (roll, seconds) => {
    const handle = first.locator('[data-trim=end]')
    const bounds = await handle.boundingBox()
    const end = (await first.boundingBox()).x + (await width(first))
    if (roll) await page.keyboard.down('Shift')
    await page.keyboard.down('Alt')
    await handle.hover()
    await page.mouse.down()
    await page.mouse.move(end + (seconds * original) / 2, bounds.y + bounds.height / 2, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.up('Alt')
    if (roll) await page.keyboard.up('Shift')
  }
  await drag(false, 0.5)
  assert((await width(first)) > original + 5)
  await undo()
  await drag(true, 0.5)
  assert(Math.abs((await width(first)) - original * 1.25) < 3)
  assert(Math.abs((await width(second)) - original * 0.75) < 3)
  if (process.env.CUTFLOW_TIMELINE_SHOT)
    await page.screenshot({ path: process.env.CUTFLOW_TIMELINE_SHOT, scale: 'css' })
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.ranges[0].out, 3.5)
  assert.equal(saved.operations.find((op) => op.detached).end, 2.5)
  assert.deepEqual(saved.operations.find((op) => op.layer).layer.keys, keys)
  await click('锁定分离音频轨')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).trackLocks, ['recording'])
  await click('新建工程')
  await order('')
  await click('打开工程 ⌘/Ctrl O')
  await order('ABC')
  await click('解锁分离音频轨')
  await undo()
  assert(Math.abs((await width(first)) - original) < 1)
  assert.deepEqual(errors, [])
  console.log(
    'Persisted track locks, atomic group moves, linked captions, overlay keys, detached audio, outward/rolling trims, undo and project reopen passed',
  )
} finally {
  await app?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 })
}
