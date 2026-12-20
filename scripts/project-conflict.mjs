// Exercise real IPC, the desktop dirty state and a separate CLI process.
// Only native file pickers and the conflict dialog are answered by the test.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'cutflow-并发编辑-'))
const file = join(root, '初剪.cutflow')
const copy = join(root, '本地副本.cutflow')
const config = join(root, 'cutflow.env')
const build = resolve(process.env.CUTFLOW_TEST_APP_DIR || '.')
const executablePath = process.env.CUTFLOW_APP
const cli = process.env.CUTFLOW_CLI
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CUTFLOW_')))
const run = (...args) => {
  const json = execFileSync(
    cli ? resolve(cli) : process.execPath,
    [...(cli ? [] : [join(build, 'dist/cli.cjs')]), ...args, '--config', config, '--json'],
    { encoding: 'utf8', env, cwd: root, timeout: 30000 },
  )
  return JSON.parse(json).result
}
let app
try {
  await writeFile(config, 'CUTFLOW_LLM_MODE=off\nCUTFLOW_ASR_MODE=off\n')
  run('create', file, resolve('samples/veo_sea.mp4'), '--fps', '24')
  app = await electron.launch({
    executablePath,
    env,
    args: ['--mute-audio', '--user-data-dir=' + root, ...(executablePath ? [] : [build])],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { file, copy }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 800)
      globalThis.target = file
      globalThis.answer = '取消'
      globalThis.conflicts = []
      dialog.showOpenDialog = async () => ({ filePaths: [file] })
      dialog.showSaveDialog = async (_, options) => ({
        filePath: options.title === '另存副本' ? copy : globalThis.target,
      })
      dialog.showMessageBoxSync = () => 1
      dialog.showMessageBox = async (_, { message, detail, buttons }) => {
        if (!message.includes('工程保存冲突')) throw Error(message)
        globalThis.conflicts.push(detail)
        const response = buttons.indexOf(globalThis.answer)
        if (response < 0) throw Error('缺少冲突选项 ' + globalThis.answer)
        return { response }
      }
    },
    { file, copy },
  )
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const fps = page.getByLabel('工程帧率', { exact: true })
  const save = async (answer) => {
    await app.evaluate((_, answer) => {
      globalThis.answer = answer
    }, answer)
    await click('保存工程 ⌘/Ctrl S')
  }
  const saved = () => page.getByText('已保存工程', { exact: true }).waitFor()
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.clip').first().waitFor()
  assert.equal(await fps.inputValue(), '24')
  await fps.selectOption('59.94')
  run('edit', file, '--steps', '[{"kind":"cut","start":0,"end":1}]')
  const edited = await readFile(file, 'utf8')
  await save('取消')
  await page.getByText('已自动保存', { exact: true }).waitFor()
  const [detail] = await app.evaluate(() => globalThis.conflicts)
  assert.match(detail, /上次读取 · 版本 1/)
  assert.match(detail, /当前窗口 .+59\.94 fps/)
  assert.match(detail, /磁盘文件 .+版本 2 .+24 fps/)
  assert.equal(await readFile(file, 'utf8'), edited)
  assert.equal(await fps.inputValue(), '59.94')

  await save('备份后重新加载')
  await page.getByText(/已重新加载，本地修改已保留/).waitFor()
  assert.equal(await fps.inputValue(), '24')
  assert.equal(await page.locator('.task.applied').count(), 1)
  const drafts = join(root, 'drafts')
  const backupFiles = (await readdir(drafts)).filter((name) => name.endsWith('.cutflow'))
  assert.equal(backupFiles.length, 1)
  const backup = run('info', join(drafts, backupFiles[0]), '--full')
  assert.equal(backup.fps, 59.94)
  assert.equal(backup.operations, 0)
  assert.equal(backup.undo, 1)
  assert.equal(await readFile(file, 'utf8'), edited)

  // Reload must replace the old baseline. An ordinary save should now work.
  await fps.selectOption('25')
  await save('取消')
  await saved()
  const current = run('info', file)
  assert.equal(current.fps, 25)
  assert.equal(current.revision, 3)
  run(
    'edit',
    file,
    '--if-revision',
    '3',
    '--steps',
    '[{"kind":"caption","start":2,"end":3,"text":"外部修改"}]',
  )
  const remote = await readFile(file, 'utf8')
  await fps.selectOption('50')
  await save('另存副本')
  await saved()
  const local = run('info', copy)
  assert.equal(local.fps, 50)
  assert.equal(local.operations, 1)
  assert.equal(local.captions, 0)
  assert.equal(await readFile(file, 'utf8'), remote)

  // Future saves follow the copy, never the other writer's file.
  await app.evaluate((_, copy) => {
    globalThis.target = copy
  }, copy)
  await click('锁定视频轨')
  await save('取消')
  await saved()
  const locked = run('info', copy)
  assert.deepEqual(locked.trackLocks, ['video'])
  assert(locked.revision > local.revision)
  assert.equal(await readFile(file, 'utf8'), remote)
  assert.equal(await app.evaluate(() => globalThis.conflicts.length), 3)
  assert.deepEqual(errors, [])
  console.log('Project conflict passed: cancel, independent draft, reload, copy and lock-only revision')
} finally {
  try {
    await app?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
