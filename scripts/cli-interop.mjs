// Verify both directions of the project format, including real undo snapshots.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = await mkdtemp(join(tmpdir(), 'cutflow-工程互通-'))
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
    { env, cwd: root, encoding: 'utf8', timeout: 30000 },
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
  const steps = [
    { kind: 'cut', start: 0, end: 1, id: 'intro' },
    { kind: 'caption', start: 1, end: 3, text: '海边的早晨', id: 'title' },
  ]
  invoke('edit', initial, '--steps', JSON.stringify(steps))
  const before = info(initial)
  assert.equal(before.undo, 1)
  assert.equal(before.duration, before.sourceDuration - 1)
  assert.equal(before.timeline.captions[0].text, steps[1].text)
  app = await electron.launch({
    executablePath,
    args: ['--mute-audio', '--user-data-dir=' + root, ...(executablePath ? [] : [resolve('.')])],
    env,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { initial, saved }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 800)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [initial] })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved })
      dialog.showMessageBoxSync = () => 1
    },
    { initial, saved },
  )
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const tasks = (count) =>
    page.waitForFunction((n) => document.querySelectorAll('.task.applied').length === n, count)
  const fps = page.getByLabel('工程帧率', { exact: true })
  await click('打开工程 ⌘/Ctrl O')
  await tasks(2)
  assert.equal(await fps.inputValue(), '24')
  await click('撤销 ⌘/Ctrl Z')
  await tasks(0)
  await click('重做 ⌘/Ctrl ⇧ Z')
  await tasks(2)
  await fps.selectOption('59.94')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  const after = info(saved)
  assert.equal(after.fps, 59.94)
  assert.equal(after.undo, before.undo + 1)
  assert(after.revision > before.revision)
  assert.deepEqual(after.steps, before.steps)
  assert.deepEqual(after.timeline.captions, before.timeline.captions)
  assert.equal(after.duration, before.duration)
  invoke('undo', saved)
  const restored = info(saved)
  assert.equal(restored.fps, 24)
  assert.equal(restored.undo, before.undo)
  assert.deepEqual(restored.steps, before.steps)
  invoke('undo', saved)
  const original = info(saved)
  assert.equal(original.undo, 0)
  assert.equal(original.duration, before.sourceDuration)
  assert.deepEqual(original.steps, [])
  console.log('CLI → desktop → CLI passed: cuts, captions, 24 → 59.94 fps, undo and redo')
} finally {
  try {
    await app?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
