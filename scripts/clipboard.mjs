// Real timeline selections, shortcuts, lock checks and project round-trip.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'cutflow-剪贴板-'))
const initial = join(root, '初剪.cutflow')
const saved = join(root, '副本.cutflow')
const executablePath = process.env.CUTFLOW_APP
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
let app
try {
  const layer = {
    track: 1,
    sticker: true,
    x: 40,
    y: 40,
    opacity: 100,
    rotation: 0,
    scale: 35,
    keys: [
      { time: 1, x: 15, y: 25, easing: 'ease-out' },
      { time: 1.5, x: 60, y: 70, scale: 60 },
    ],
  }
  await writeFile(
    initial,
    JSON.stringify({
      version: 6,
      revision: 0,
      name: '剪贴板',
      ratio: '16:9',
      assets: [
        { id: 'a', path: resolve('samples/veo_sea.mp4') },
        { id: 'b', path: resolve('samples/veo_rain.mp4') },
        { id: 'heart', path: resolve('resources/stickers/heart.gif') },
      ],
      sequence: ['a', 'b'],
      ranges: [
        { in: 0, out: 4 },
        { in: 0, out: 6 },
      ],
      operations: [
        { id: 'speed', status: 'applied', kind: 'speed', start: 0, end: 4, value: 2 },
        { id: 'volume', status: 'applied', kind: 'volume', start: 0, end: 4, value: 0.4 },
        { id: 'zoom', status: 'applied', kind: 'zoom', start: 0, end: 4, value: 1.5 },
        {
          id: 'color',
          status: 'applied',
          kind: 'effect',
          effect: 'color',
          start: 0,
          end: 4,
          params: { brightness: 0.2, contrast: 1.15, saturation: 1.2 },
        },
        { id: 'caption', status: 'applied', kind: 'caption', start: 0.5, end: 2, text: '第一句' },
        {
          id: 'layer',
          status: 'applied',
          kind: 'overlay',
          start: 1,
          end: 3,
          assetId: 'heart',
          layer,
          mediaOffset: 1,
        },
      ],
    }),
  )
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(root, 'session'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(15000)
  await app.evaluate(
    ({ BrowserWindow, dialog }, { initial, saved }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1060, 800)
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      let opens = 0
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [opens++ ? saved : initial] })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved })
      dialog.showMessageBoxSync = () => 1
    },
    { initial, saved },
  )
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const shortcut = (key) => page.keyboard.press(mod + '+' + key)
  const copy = '复制所选 ⌘/Ctrl C'
  const paste = '粘贴到播放头 ⌘/Ctrl V'
  const duplicate = '创建副本 ⌘/Ctrl D'
  const clips = page.locator('.video-lane .clip')
  const captions = page.locator('.caption-lane .cue')
  const layers = page.locator('.layer-block')
  await click('打开工程 ⌘/Ctrl O')
  await clips.nth(1).waitFor()
  assert(await button(paste).isDisabled())
  const toolbar = page.locator('.tracks .toolbar')
  assert(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await clips.first().click()
  await click('锁定视频轨')
  assert(await button(duplicate).isDisabled())
  assert(await button(copy).isEnabled())
  await click('解锁视频轨')
  await page.getByTitle('重命名工程', { exact: true }).click()
  const field = page.locator('.project-name input')
  assert(
    await field.evaluate((el) =>
      ['c', 'v', 'd'].every((key) =>
        el.dispatchEvent(
          new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }),
        ),
      ),
    ),
  )
  await field.press('Enter')
  await shortcut('d')
  await clips.nth(2).waitFor()
  assert.equal(await layers.count(), 2)
  assert.equal(await captions.count(), 2)
  await click('撤销 ⌘/Ctrl Z')
  await clips.nth(2).waitFor({ state: 'detached' })
  assert.equal(await layers.count(), 1)
  await clips.first().click()
  await shortcut('c')
  await clips.nth(1).click()
  await shortcut('Shift+v')
  const choose = (name) => page.getByRole('checkbox', { name, exact: true })
  await choose('声音').uncheck()
  await choose('运镜').uncheck()
  await click('粘贴所选属性')
  await page.getByText('已粘贴属性', { exact: true }).waitFor()
  await page.locator('.cue.effect-effect').nth(1).waitFor()
  await click('粘贴属性 ⌘/Ctrl ⇧ V')
  await choose('调色').uncheck()
  await click('粘贴所选属性')
  await page.getByText('已粘贴属性', { exact: true }).waitFor()
  await captions.first().click()
  await layers.first().click({ modifiers: ['Shift'] })
  assert.equal(await page.locator('.cue.active').count(), 2)
  await click(copy)
  assert(await button(paste).isDisabled())
  await page.locator('.ruler').click()
  await click('锁定字幕轨')
  assert(await button(paste).isDisabled())
  await click('解锁字幕轨')
  assert(await button(paste).isEnabled())
  await shortcut('v')
  await layers.nth(1).waitFor()
  assert.equal(await captions.count(), 2)
  assert.equal(await page.locator('.layer-block .block-key').count(), 4)
  await click('撤销 ⌘/Ctrl Z')
  await captions.nth(1).waitFor({ state: 'detached' })
  assert.equal(await layers.count(), 1)
  await click('重做 ⌘/Ctrl ⇧ Z')
  await layers.nth(1).waitFor()
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const { operations } = JSON.parse(await readFile(saved, 'utf8'))
  assert.deepEqual(
    operations.filter((op) => op.kind === 'volume').map((op) => op.value),
    [0.4, 0.4],
  )
  assert.deepEqual(
    operations.filter((op) => op.kind === 'zoom').map((op) => op.value),
    [1.5, 1.5],
  )
  assert.equal(operations.filter((op) => op.kind === 'speed').length, 1)
  assert.deepEqual(
    operations.filter((op) => op.effect === 'color').map((op) => [op.start, op.end]),
    [
      [0, 4],
      [4, 10],
    ],
  )
  const pasted = operations.findLast((op) => op.layer)
  const text = operations.findLast((op) => op.kind === 'caption')
  assert.deepEqual(pasted.layer, layer)
  assert.equal(pasted.mediaOffset, 1)
  assert.equal(pasted.start - text.start, 0.25)
  assert.equal(pasted.end - pasted.start, 1)
  assert.equal(text.end - text.start, 0.75)
  assert.equal(new Set(operations.map((op) => op.id)).size, operations.length)
  await clips.first().click()
  await click(copy)
  assert(await button(paste).isEnabled())
  await click('新建工程')
  await clips.first().waitFor({ state: 'detached' })
  await click('打开工程 ⌘/Ctrl O')
  await layers.nth(1).waitFor()
  assert(await button(paste).isDisabled())
  assert.deepEqual(errors, [])
  console.log(
    'Timeline clipboard, attributes, keyboard and input handling, conflicts, locks, undo, redo and reopen passed',
  )
} finally {
  await app?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 })
}
