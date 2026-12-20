// Exercise the desktop, bundled CLI and detached worker in one isolated workspace.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFile,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
  mkdir,
  realpath,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const root = await realpath(await mkdtemp(join(tmpdir(), 'Cutflow 批量 ')))
const source = join(root, '原片'),
  destination = join(root, '成片'),
  saved = join(root, '横竖双版.json')
const executablePath = process.env.CUTFLOW_APP
const cli = process.env.CUTFLOW_CLI
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(CUTFLOW_|ELECTRON_|NODE_OPTIONS)/.test(key)),
  ),
  HOME: root,
  CUTFLOW_JOBS_DIR: join(root, 'jobs'),
}
const run = (...args) => {
  const data = execFileSync(
    cli ? resolve(cli) : process.execPath,
    [...(cli ? [] : [resolve('dist/cli.cjs')]), ...args, '--json'],
    { env, cwd: root, encoding: 'utf8', timeout: 90000 },
  )
  return JSON.parse(data).result
}
const digest = (file) =>
  execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v', '-map', '0:a', '-f', 'md5', '-'], {
    env,
    encoding: 'utf8',
  })
const prefix = process.env.CUTFLOW_WORKFLOW_SHOT
const errors = []
let page, app
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const click = (name) => button(name).click()
const shot = async (tag) => {
  if (!prefix) return
  await page.waitForTimeout(180)
  await page.screenshot({ path: prefix + '-' + tag + '.png', scale: 'css' })
}
const check = async () => {
  await click('预检工作流')
  await page.waitForSelector('.wf-verified, .wf-message[role="alert"]')
  assert(await page.locator('.wf-verified').isVisible(), await page.locator('.wf-message').innerText())
}
const issue = async (pattern) => {
  const alert = page.locator('.wf-message[role="alert"]')
  await alert.waitFor()
  assert.match(await alert.innerText(), pattern)
}
const waitJob = async (trial) => {
  const row = page.locator('.wf-latest').filter({ hasText: trial ? '单条试跑' : '批量任务' })
  await row.waitFor()
  const id = await row.getAttribute('data-workflow-job')
  await page
    .locator(
      '[data-workflow-job="' +
        id +
        '"]:is([data-status=done],[data-status=failed],[data-status=interrupted])',
    )
    .waitFor({ timeout: 90000 })
  assert.equal(await row.getAttribute('data-status'), 'done', await row.innerText())
  return run('jobs', 'wait', id)
}
try {
  await mkdir(source)
  await mkdir(destination)
  for (const [name, file] of [
    ['海边', 'veo_sea'],
    ['雨夜', 'veo_rain'],
  ])
    await copyFile(resolve('samples', file + '.mp4'), join(source, name + '.mp4'))
  await mkdir(join(source, '子目录'))
  await writeFile(join(source, '子目录', '不参与.mp4'), 'skip')
  await writeFile(join(source, '说明.txt'), 'skip')
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(root, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    env,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(
    ({ BrowserWindow, dialog, shell }, paths) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1280, 800)
      win.webContents.setBackgroundThrottling(false)
      if (!paths.show) win.hide()
      globalThis.approve = false
      globalThis.revealed = []
      shell.openPath = async (path) => {
        globalThis.revealed.push(path)
        return ''
      }
      dialog.showOpenDialog = async (_, options) => ({ canceled: false, filePaths: [paths[options.title]] })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths['打开工作流'] })
      dialog.showMessageBox = async (_, options) => {
        if (options.buttons?.includes('使用文件夹')) return { response: 1 }
        if (!options.message.includes('2 条素材') || !options.detail.includes('4 个视频'))
          throw Error('意外的确认请求')
        return { response: globalThis.approve ? 1 : 0 }
      }
      dialog.showMessageBoxSync = () => 1
    },
    { 选择素材文件夹: source, 选择输出文件夹: destination, 打开工作流: saved, show: !!prefix },
  )
  await click('导出队列')
  await click('批量工作流')
  await shot('empty')
  assert(await button('批量提交').isDisabled())
  await click('选择素材文件夹')
  await click('选择输出文件夹')
  await page.locator('.wf-files button').nth(1).waitFor()
  assert.equal(await page.locator('.wf-files button').count(), 2)
  await click('添加步骤')
  await click('添加步骤')
  const row = (n, field) => page.locator('[data-workflow-step="' + n + '"] [data-field="' + field + '"]')
  await row(2, 'kind').selectOption('cut')
  await row(2, 'start').fill('2')
  await row(2, 'end').fill('9')
  await click('预检工作流')
  await issue(/第 1 项.*海边/)
  await row(2, 'end').fill('7.5')
  await click('上移第 2 步')
  assert.equal(await row(1, 'kind').inputValue(), 'cut')
  await row(2, 'text').fill('片段 {index} · {name}')
  await click('添加版本')
  await click('删除版本 3')
  const file = page.locator('[data-workflow-render="2"] [data-field=file]')
  await file.fill('{index}-{name}-youtube.mp4')
  await click('预检工作流')
  await issue(/重复/)
  await file.fill('{index}-{name}-shorts.mp4')
  await click('保存工作流')
  await page.getByText(/已保存 · 横竖双版/).waitFor()
  const manifest = JSON.parse(await readFile(saved, 'utf8'))
  assert.equal(manifest.template.steps[0].kind, 'cut')
  assert.equal(manifest.template.renders.length, 2)
  assert.equal(manifest.folder, source)
  await click('删除第 1 步')
  await click('打开工作流')
  await row(2, 'text').waitFor()
  assert.equal(await row(2, 'text').inputValue(), '片段 {index} · {name}')
  await check()
  const inspect = run('workflow', 'run', saved, '--dry-run', '--verify-edits')
  assert.deepEqual(
    inspect.checked.map((i) => i.duration),
    [2, 2],
  )
  assert.deepEqual(await readdir(destination), [])
  await page.locator('.wf-files button').nth(1).click()
  assert.match(await page.locator('.wf-targets').innerText(), /002-雨夜-shorts.mp4/)
  await shot('checked')
  const visibleRows = () =>
    page.evaluate(() => {
      const fields = document.querySelector('.workflow-steps')
      const children = [...fields.children].map((el) => Math.round(el.getBoundingClientRect().height))
      return { children, height: fields.clientHeight, rendered: fields.scrollHeight }
    })
  for (const height of (await visibleRows()).children)
    assert(height > 10, JSON.stringify(await visibleRows()))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1060, 700))
  await shot('compact')
  assert(
    await page.evaluate(() =>
      ['dialog', '.wf-settings', '.wf-preview', '.wf-body'].every((sel) => {
        const e = document.querySelector(sel)
        return e.scrollWidth <= e.clientWidth + 1
      }),
    ),
  )
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800))
  await click('命令行任务')
  await click('批量工作流')
  assert(await page.locator('.wf-verified').isVisible())
  await click('批量提交 · 2')
  await page.locator('.wf-toolbar button:enabled').first().waitFor()
  assert.deepEqual(run('jobs', 'list'), [])
  await writeFile(join(source, '新增.mp4'), 'changed')
  await click('试跑一条')
  await issue(/变化/)
  assert.deepEqual(await readdir(destination), [])
  await rename(join(source, '新增.mp4'), join(root, '新增.mp4'))
  await check()
  await click('试跑一条')
  const trial = await waitJob(true)
  assert.equal(trial.total, 1)
  const trialDir = join(destination, (await readdir(destination))[0])
  assert.match(basename(trialDir), /^Cutflow-试跑-/)
  assert.deepEqual((await readdir(trialDir)).sort(), inspect.checked[1].files.map((f) => basename(f)).sort())
  await click('打开输出文件夹')
  assert.deepEqual(await app.evaluate(() => globalThis.revealed), [trialDir])
  await shot('trial')
  await app.evaluate(() => {
    globalThis.approve = true
  })
  await click('批量提交 · 2')
  const batch = await waitJob(false)
  assert.equal(batch.total, 2)
  await shot('done')
  await click('预检工作流')
  await issue(/已存在|冲突/)
  await click('查看任务')
  await page.locator('[data-job-id="' + batch.id + '"][data-status=done]').waitFor()
  await shot('queue')
  assert.deepEqual(
    batch.items.map((i) => i.files),
    inspect.checked.map((i) => i.files),
  )
  const reference = join(root, '桌面结果')
  await mkdir(reference)
  for (const f of inspect.targets) {
    if (f.endsWith('.mp4')) {
      const media = run('probe', f)[0]
      assert.equal(media.hasAudio, true)
      assert(Math.abs(media.duration - 2) < 0.05)
      assert.deepEqual([media.width, media.height], f.endsWith('shorts.mp4') ? [720, 1280] : [1280, 720])
      if (basename(f).startsWith('002')) assert.equal(digest(f), digest(join(trialDir, basename(f))))
    } else {
      const info = run('info', f, '--full')
      assert.equal(info.duration, 2)
      assert.equal(info.timeline.captions[0].text, '片段 ' + basename(f).slice(0, 3) + ' · ' + info.name)
    }
    await rename(f, join(reference, basename(f)))
  }
  const terminal = run('workflow', 'run', saved)
  assert.equal(terminal.completed, 2)
  for (const f of inspect.targets.filter((f) => f.endsWith('.mp4')))
    assert.equal(digest(f), digest(join(reference, basename(f))))
  assert.deepEqual(errors, [])
  console.log(
    'Folder workflow passed: validation, save and reopen, stale inputs, isolated trial, confirmed batch, 4 matching CLI video and audio outputs',
  )
} catch (error) {
  if (page) {
    console.error(
      (
        await page
          .locator('dialog')
          .first()
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-900),
    )
    await shot('error').catch(() => {})
  }
  throw error
} finally {
  try {
    await app?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
