// A local rough proposal and its desktop review share no model or user data.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = await mkdtemp(join(tmpdir(), 'cutflow-提案审阅-'))
const file = join(root, '原版.cutflow'),
  copy = join(root, '采纳.cutflow')
const proposal = join(root, '初剪.json'),
  config = join(root, 'cutflow.env')
const build = resolve(process.env.CUTFLOW_TEST_APP_DIR || '.')
const executablePath = process.env.CUTFLOW_APP
const cli = process.env.CUTFLOW_CLI
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CUTFLOW_')))
function run(...args) {
  const output = execFileSync(
    cli ? resolve(cli) : process.execPath,
    [...(cli ? [] : [join(build, 'dist/cli.cjs')]), ...args, '--config', config, '--json'],
    { env, cwd: root, encoding: 'utf8', timeout: 30000 },
  )
  return JSON.parse(output).result
}
let app
try {
  await writeFile(config, 'CUTFLOW_LLM_MODE=off\nCUTFLOW_ASR_MODE=off\n')
  run('create', file, resolve('samples/veo_sea.mp4'))
  // Simulate an existing transcript with no displayed captions.
  const p = JSON.parse(await readFile(file, 'utf8'))
  p.transcript = [
    { id: 'a', start: 0, end: 1, text: '您好' },
    { id: 'b', start: 1, end: 3, text: '点击演示' },
    { id: 'c', start: 3, end: 4, text: '谢谢' },
  ]
  const original = JSON.stringify(p)
  await writeFile(file, original)
  const result = run(
    'rough',
    file,
    '--local',
    '--prompt',
    '剪辑成 2 秒的产品演示，加字幕',
    '--proposal',
    proposal,
  )
  const index = result.steps.find((s) => s.op?.text === '点击演示').index
  const sealed = await readFile(proposal, 'utf8')
  assert.equal(result.applied, false)
  app = await electron.launch({
    executablePath,
    env,
    args: ['--mute-audio', '--user-data-dir=' + root, ...(executablePath ? [] : [build])],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { file, copy }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 800)
      dialog.showOpenDialog = async () => ({ filePaths: [file] })
      dialog.showSaveDialog = async () => ({ filePath: copy })
      dialog.showMessageBoxSync = () => 1
    },
    { file, copy },
  )
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const choose = () => page.getByLabel('选择剪辑提案').setInputFiles(proposal)
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.clip').first().waitFor()
  const stickerFile = join(root, '贴纸.json')
  run('plan', file, '--local', '--prompt', '第 2 到 5 秒右上角放一个跳动的爱心', '--proposal', stickerFile)
  await click('审阅剪辑提案')
  await page.getByLabel('选择剪辑提案').setInputFiles(stickerFile)
  await page.locator('.proposal-locate').filter({ hasText: '心跳' }).waitFor()
  await click('采纳所选步骤')
  await page.locator('.layer-block').first().waitFor()
  await click('撤销 ⌘/Ctrl Z')
  await page.locator('.layer-block').first().waitFor({ state: 'detached' })
  await click('审阅剪辑提案')
  await choose()
  await page.getByText('初剪.json', { exact: true }).waitFor()
  await page.locator('.proposal-locate').first().waitFor()
  const layout = await page.locator('.proposal-step:has(.proposal-locate)').evaluateAll((rows) =>
    rows.map((row) => ({
      height: row.clientHeight,
      checkbox: row.querySelector('input').offsetWidth,
      description: row.querySelector('.proposal-locate span').clientWidth,
      overflows: row.scrollWidth > row.clientWidth + 1,
    })),
  )
  assert(layout.length > 0)
  for (const r of layout) {
    assert(r.checkbox <= 24 && r.description > 180 && r.height < 120 && !r.overflows, JSON.stringify(r))
  }
  const locate = () => page.locator('.proposal-locate').filter({ hasText: '点击演示' }).click()
  await locate()
  for (const [action, seconds] of [
    ['试听当前剪辑', 4],
    ['试听勾选效果', 2],
  ]) {
    await click(action)
    const video = page.locator('.proof video')
    await video.waitFor({ timeout: 90000 })
    await video.evaluate((v) => v.play())
    await page.waitForFunction(() => document.querySelector('.proof video')?.currentTime > 0.1)
    const duration = await video.evaluate((v) => v.duration)
    assert(Math.abs(duration - seconds) < 0.05, action + ' · ' + duration)
    await click('返回审阅')
    await page.locator('.proposal-locate[aria-pressed=true]').waitFor()
  }
  assert.equal(await page.locator('.task.applied').count(), 0)
  await click('全不选')
  assert(await page.getByRole('button', { name: '采纳所选步骤' }).isDisabled())
  await page.getByLabel('采纳步骤 ' + index, { exact: true }).check()
  await locate()
  await page.locator('.proposal-locate[aria-pressed=true]').waitFor()
  await click('编辑步骤 ' + index)
  await page.locator('dialog textarea').fill('点击播放演示')
  await click('保存修改')
  await page.getByText('已编辑 ·', { exact: true }).waitFor()
  await click('采纳所选步骤')
  const caption = page.locator('.task.applied').filter({ hasText: '点击播放演示' })
  await caption.waitFor()
  assert.equal(await page.locator('.task.applied').count(), 1)
  await click('审阅剪辑提案')
  await choose()
  await page.getByText(/工程或素材已变化/).waitFor()
  await click('取消')
  await click('撤销 ⌘/Ctrl Z')
  await caption.waitFor({ state: 'detached' })
  await click('重做 ⌘/Ctrl ⇧ Z')
  await caption.waitFor()
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = run('info', copy, '--full')
  assert.equal(saved.steps.length, 1)
  assert.equal(saved.timeline.captions[0].text, '点击播放演示')
  assert.equal(saved.undo, 1)
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal(await readFile(proposal, 'utf8'), sealed)
  assert.deepEqual(errors, [])
  console.log(
    'Proposal review passed: CLI → desktop, before/after playback, selection, locate, edit, stale detection, undo, redo and save',
  )
} finally {
  try {
    await app?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
