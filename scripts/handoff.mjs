// Use the installed CLI and actual desktop IPC with an isolated Mac profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = await mkdtemp(join(tmpdir(), 'Cutflow 交接 & 测试-'))
const project = join(root, '海边.cutflow')
const cli = process.env.CUTFLOW_CLI
const executablePath = process.env.CUTFLOW_APP
const invoke = (...args) =>
  JSON.parse(
    execFileSync(cli || process.execPath, [...(cli ? [] : [resolve('dist/cli.cjs')]), ...args, '--json'], {
      encoding: 'utf8',
      timeout: 60000,
    }),
  ).result
let app
try {
  invoke('create', project, resolve('samples/veo_sea.mp4'), '--fps', '24')
  invoke(
    'edit',
    project,
    '--steps',
    JSON.stringify([
      { kind: 'cut', start: 1, end: 5.5 },
      { kind: 'caption', start: 0.5, end: 6, text: '海边的清晨' },
    ]),
  )
  const before = await readFile(project)
  const original = await readdir(root)
  const args = ['handoff', project, '--height', '720', '--target']
  const plan = invoke(...args, 'jianying', '--dry-run')
  assert.equal(plan.shots, 2)
  assert.equal(plan.originals.length, 1)
  assert(plan.warnings.some((w) => w.includes('实验性')))
  assert.deepEqual(await readdir(root), original)
  const exported = invoke(...args, 'resolve', '-o', root)
  assert(exported.files.includes('timeline.xml') && exported.files.includes('timeline.otio'))
  for (const f of exported.files) assert((await stat(join(exported.directory, f))).size > 0)
  const cliShots = invoke(...args, 'clips', '-o', root)
  assert(!cliShots.files.some((f) => f.startsWith('media/')))
  assert(cliShots.files.includes('shots/0002.mp4'))
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(root, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(30000)
  await app.evaluate(
    ({ BrowserWindow, dialog }, { root, project, shot }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1120, shot ? 1000 : 700)
      win.webContents.setBackgroundThrottling(false)
      if (!shot) win.hide()
      dialog.showOpenDialog = async (_win, opts) => ({
        canceled: false,
        filePaths: [opts.properties.includes('openDirectory') ? root : project],
      })
      dialog.showMessageBoxSync = () => 1
    },
    { root, project, shot: !!process.env.CUTFLOW_HANDOFF_SHOT },
  )
  const press = (name) =>
    page.getByRole('button', { name, exact: true, disabled: false }).first().press('Enter')
  await press('打开工程 ⌘/Ctrl O')
  await page.locator('.video-lane .clip').first().waitFor()
  await press('导出')
  const dialog = page.locator('dialog')
  await dialog.getByLabel('导出内容').selectOption('handoff')
  const target = dialog.getByLabel('交接软件或格式')
  await target.selectOption('stems')
  await dialog.getByText(/mix.wav 与原声分轨/).waitFor()
  assert.equal(await dialog.getByLabel('画面尺寸').count(), 0)
  await target.selectOption('prores-hq')
  await dialog.getByText(/master.mov ·/).waitFor()
  await target.selectOption('jianying')
  await dialog.getByLabel('画面尺寸').selectOption('720')
  await dialog.getByText(/1280 × 720 · 24 fps/).waitFor()
  await dialog.getByText(/剪映专业版 草稿为实验性/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: '加入后台队列' }).count(), 0)
  assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
  if (process.env.CUTFLOW_HANDOFF_SHOT)
    await dialog.screenshot({ path: process.env.CUTFLOW_HANDOFF_SHOT, scale: 'css' })
  await press('选择位置并导出')
  await dialog.waitFor({ state: 'detached', timeout: 90000 })
  const pack = join(
    root,
    (await readdir(root)).find((f) => f.startsWith('Cutflow-jianying-')),
  )
  const draft = JSON.parse(await readFile(join(pack, 'draft', 'draft_info.json'), 'utf8'))
  assert.equal(draft.tracks.find((t) => t.type === 'video').segments.length, 2)
  assert(draft.tracks.some((t) => t.type === 'text'))
  assert(draft.materials.videos.every((v) => v.path.startsWith(join(pack, 'media'))))
  assert((await readFile(join(pack, 'captions.srt'), 'utf8')).includes('海边的清晨'))
  assert.equal((await readdir(join(pack, 'shots'))).length, 2)
  assert.deepEqual(await readFile(project), before)
  assert.deepEqual(errors, [])
  console.log(
    'Handoff passed · CLI review / Resolve / no-originals shots, desktop Jianying project, subtitles and audio',
  )
} finally {
  await app?.close().catch(() => {})
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
