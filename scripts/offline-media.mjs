// Start from a real CLI edit. Only the test's copies move, never the sample originals.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = await mkdtemp(join(tmpdir(), 'cutflow-离线重连-'))
const first = join(root, '海边.mp4')
const next = join(root, '雨中.mp4')
const folder = join(root, '移动后')
const relocated = join(folder, '备份', '片头原件.mp4')
const project = join(root, '初剪.cutflow')
const offline = join(root, '离线保留.cutflow')
const restored = join(root, '重新连接.cutflow')
const config = join(root, 'cutflow.env')
const home = join(root, 'home')
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CUTFLOW_|ELECTRON_|NODE_OPTIONS$)/i.test(k)),
  ),
  HOME: home,
  USERPROFILE: home,
  XDG_CONFIG_HOME: home,
  APPDATA: home,
  LOCALAPPDATA: home,
}
const executablePath = process.env.CUTFLOW_APP
const cli = process.env.CUTFLOW_CLI
function invoke(...args) {
  const stdout = execFileSync(
    cli ? resolve(cli) : process.execPath,
    [...(cli ? [] : [resolve('dist/cli.cjs')]), ...args, '--config', config, '--json'],
    { cwd: root, env, encoding: 'utf8', timeout: 45000 },
  )
  const { ok, result } = JSON.parse(stdout)
  assert.equal(ok, true)
  return result
}
const info = (path) => invoke('info', path, '--full')
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
let app
try {
  await mkdir(home)
  await mkdir(join(folder, '备份'), { recursive: true })
  await writeFile(config, 'CUTFLOW_LLM_MODE=off\nCUTFLOW_ASR_MODE=off\n')
  await copyFile(resolve('samples/veo_sea.mp4'), first)
  await copyFile(resolve('samples/veo_rain.mp4'), next)
  invoke('create', project, first, next, '--fps', '24')
  const [sea] = info(project).assets
  invoke(
    'edit',
    project,
    '--steps',
    JSON.stringify([
      { id: 'intro-split', kind: 'split', start: 0.75 },
      { id: 'intro-tail', kind: 'cut', start: 1.5, end: sea.duration },
    ]),
  )
  const text = '保留这行字幕'
  invoke(
    'edit',
    project,
    '--steps',
    JSON.stringify([{ id: 'intro-title', kind: 'caption', start: 0, end: 1.25, text }]),
  )
  const before = info(project)
  assert.equal(before.undo, 2)
  assert.deepEqual(
    before.timeline.clips.map((c) => c.start),
    [0, 0.75, 1.5],
  )
  await rename(first, relocated)
  // A matching filename with the wrong content must lose to the renamed original.
  await copyFile(next, join(folder, basename(first)))

  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(root, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    env,
    timeout: 30000,
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(25000)
  await app.evaluate(
    ({ BrowserWindow, dialog }, { project, offline, restored, folder, relocated }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1060, 700)
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      const open = [project, offline, restored, offline]
      const save = [offline, restored]
      const calls = (globalThis.offlineTest = { warnings: 0, scans: 0, manual: 0 })
      dialog.showMessageBoxSync = () => 1
      dialog.showMessageBox = async (_, options) => {
        const index = options.buttons?.indexOf('离线打开') ?? -1
        if (index < 0) throw Error('Unexpected dialog: ' + options.message)
        calls.warnings++
        return { response: index }
      }
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: save.shift() })
      dialog.showOpenDialog = async (_, options) => {
        if (options.title === '扫描素材文件夹') {
          calls.scans++
          return { canceled: false, filePaths: [folder] }
        }
        if (options.title === '选择原始素材') {
          calls.manual++
          return { canceled: false, filePaths: [relocated] }
        }
        if (!options.filters?.some((f) => f.extensions.includes('cutflow')))
          throw Error('Unexpected picker: ' + options.title)
        return { canceled: false, filePaths: [open.shift()] }
      }
    },
    { project, offline, restored, folder, relocated },
  )
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const clips = page.locator('.video-lane .clip')
  const caption = page.locator('.caption-lane .cue')
  const missing = page.locator('.preview-offline')
  const connected = () =>
    page.waitForFunction(() =>
      [...document.querySelectorAll('.screen > video')].some(
        (video) => video.style.visibility === 'visible' && video.readyState >= 2 && !video.seeking,
      ),
    )
  const open = async (isOffline) => {
    await click('打开工程 ⌘/Ctrl O')
    await clips.nth(2).waitFor()
    assert.equal(await clips.count(), 3)
    assert.equal(await caption.textContent(), text)
    assert.equal(await page.getByLabel('工程帧率', { exact: true }).inputValue(), '24')
    if (isOffline) {
      await missing.waitFor()
      assert.equal(await missing.locator('span').textContent(), basename(first))
      await button('重新连接素材').waitFor()
    } else {
      await connected()
      assert(await missing.isHidden())
      assert.equal(await button('重新连接素材').count(), 0)
    }
  }
  const save = async () => {
    await click('保存工程 ⌘/Ctrl S')
    await page.getByText('已保存工程', { exact: true }).waitFor()
  }
  const reset = async () => {
    await click('新建工程')
    await clips.first().waitFor({ state: 'detached' })
  }
  const checkUndo = async (isOffline) => {
    await click('撤销 ⌘/Ctrl Z')
    await caption.waitFor({ state: 'detached' })
    assert.equal(await clips.count(), 3)
    await click('撤销 ⌘/Ctrl Z')
    await clips.nth(2).waitFor({ state: 'detached' })
    assert.equal(await clips.count(), 2)
    assert.equal(await missing.isVisible(), isOffline)
    await click('重做 ⌘/Ctrl ⇧ Z')
    await clips.nth(2).waitFor()
    await click('重做 ⌘/Ctrl ⇧ Z')
    await caption.waitFor()
    assert.equal(await caption.textContent(), text)
    assert.equal(await missing.isVisible(), isOffline)
  }
  await open(true)
  // During the absent picture composited captions still paint over the placeholder.
  assert(
    await page.locator('.screen > canvas').evaluate((canvas) => {
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      return pixels.some((value, i) => i % 4 === 3 && value > 0)
    }),
  )
  assert(
    await page
      .locator('.screen > video')
      .evaluateAll((videos) => videos.every((v) => v.style.visibility === 'hidden')),
  )
  await click('播放 Space')
  await connected()
  await click('暂停 Space')
  assert(await missing.isHidden())
  assert.match(await page.locator('.times > span').first().textContent(), /^00:0(?:1\.[5-9]|[2-9]\.)/)
  await save()
  const snapshot = await read(offline)
  assert.deepEqual(snapshot.operations, before.steps)
  assert.equal(snapshot.undo.length, 2)
  assert.equal(basename(snapshot.assets[0].path), basename(first))
  assert.equal(snapshot.assets[0].duration, sea.duration)
  assert.match(snapshot.assets[0].fingerprint, /^[a-f0-9]{64}$/)
  await reset()
  await open(true)
  await checkUndo(true)
  await click('重新连接素材')
  const dialog = page.locator('dialog[open]:has(.offline-files)')
  await dialog.waitFor()
  await page.keyboard.press('s')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await clips.count(), 3)
  await click('重新连接素材')
  await click('扫描文件夹')
  await dialog.locator('.offline-match').waitFor()
  assert.equal(await dialog.locator('.offline-match').textContent(), '候选文件 · ' + basename(relocated))
  assert(await missing.isVisible())
  await click('确认连接 ' + basename(first))
  await dialog.waitFor({ state: 'detached' })
  await connected()
  assert(await missing.isHidden())
  assert.equal(await button('重新连接素材').count(), 0)
  await checkUndo(false)
  await save()
  const after = info(restored)
  assert.equal(after.undo, before.undo)
  assert.equal(after.duration, before.duration)
  assert.equal(basename(after.assets[0].path), basename(relocated))
  assert.deepEqual(after.steps, before.steps)
  assert.deepEqual(after.timeline.captions, before.timeline.captions)
  const times = (doc) => doc.timeline.clips.map((c) => [c.start, c.end, c.in, c.out])
  assert.deepEqual(times(after), times(before))
  await reset()
  await open(false)
  await checkUndo(false)
  await reset()
  // The other saved copy still references the old path and supports a manual pick.
  await open(true)
  await click('重新连接素材')
  await click('手动连接 ' + basename(first))
  await dialog.waitFor({ state: 'detached' })
  await connected()
  assert(await missing.isHidden())
  assert.deepEqual(await app.evaluate(() => globalThis.offlineTest), { warnings: 3, scans: 1, manual: 1 })
  assert.deepEqual(errors, [])
  console.log(
    'Offline timeline, subtitle painting, playback handoff, save/reopen, folder match, explicit and manual reconnection, undo and redo passed',
  )
} finally {
  try {
    await app?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 })
  }
}
