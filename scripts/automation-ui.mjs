// CLI and desktop share only an isolated jobs directory. Exercise a failed
// local worker, desktop retry and removal without modifying the user's jobs.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'cutflow-任务队列-'))
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(CUTFLOW_|ELECTRON_|NODE_OPTIONS)/.test(key)),
  ),
  CUTFLOW_JOBS_DIR: join(root, 'jobs'),
  HOME: root,
}
const build = resolve(process.env.CUTFLOW_TEST_APP_DIR || '.')
const executablePath = process.env.CUTFLOW_APP
const cli = process.env.CUTFLOW_CLI
function run(...args) {
  const json = execFileSync(
    cli ? resolve(cli) : process.execPath,
    [...(cli ? [] : [join(build, 'dist/cli.cjs')]), ...args, '--json'],
    { cwd: root, env, encoding: 'utf8', timeout: 30000 },
  )
  const { ok, result } = JSON.parse(json)
  assert.equal(ok, true)
  return result
}

let app
try {
  const input = join(root, '录屏.mp4')
  const output = '成片.cutflow'
  const movie = '片头.mp4'
  const task = {
    inputs: ['录屏.mp4'],
    steps: [{ kind: 'cut', start: 0, end: 1 }],
    project: output,
    renders: [{ file: movie, height: 720, start: 0, end: 1 }],
  }
  await writeFile(input, 'incomplete media')
  await writeFile(join(root, 'task.json'), JSON.stringify(task))
  await writeFile(join(root, 'cutflow.env'), 'CUTFLOW_LLM_MODE=off\nCUTFLOW_ASR_MODE=off\n')
  const { id } = run('jobs', 'submit', 'task.json')
  app = await electron.launch({
    executablePath,
    env,
    args: ['--mute-audio', '--user-data-dir=' + root, ...(executablePath ? [] : [build])],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await app.evaluate(({ BrowserWindow, dialog }, id) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 800)
    globalThis.prompts = []
    dialog.showMessageBox = async (_, options) => {
      if (!options.detail?.includes(id) || options.cancelId !== 0) throw Error('意外的任务对话框')
      globalThis.prompts.push(options.buttons[1])
      return { response: 1 }
    }
    dialog.showMessageBoxSync = () => 1
  }, id)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  await click('导出队列')
  await click('命令行任务')
  const item = '[data-job-id="' + id + '"]'
  const row = page.locator(item)
  await page.locator(item + '[data-status=failed]').waitFor()
  assert.match(await row.innerText(), /task\.json/)
  assert.match(await row.innerText(), /第 1 次执行/)
  assert((await row.locator('.error').innerText()).length > 0)
  assert.equal(run('jobs', 'status', id).status, 'failed')

  await copyFile(resolve('samples/veo_sea.mp4'), input)
  await click('重试')
  await page.locator(item + '[data-status=done]').waitFor()
  assert.match(await row.innerText(), /第 2 次执行/)
  assert.match(await row.innerText(), /已完成 · 1\/1/)
  const completed = run('jobs', 'wait', id)
  assert.equal(completed.attempt, 2)
  assert.equal(completed.items[0].files.length, 2)
  assert.equal(run('info', output).operations, 1)
  assert.equal(run('probe', movie)[0].duration, 1)
  const before = await readFile(join(root, output), 'utf8')
  await click('移除任务记录')
  await page.getByText('暂无命令行任务', { exact: false }).waitFor()
  assert.deepEqual(run('jobs', 'list'), [])
  assert.equal(await readFile(join(root, output), 'utf8'), before)
  assert.equal(run('probe', movie)[0].duration, 1)
  assert.deepEqual(await app.evaluate(() => globalThis.prompts), ['继续处理', '移除记录'])
  assert.deepEqual(errors, [])
  console.log('CLI jobs → desktop queue passed: failure, confirmed retry, completion and record-only removal')
} finally {
  try {
    await app?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
