// Exercise actual desktop recovery and CLI reuse in one throwaway profile.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { waitForQueue } from './wait-for-queue.mjs'

const root = await mkdtemp(join(tmpdir(), 'Cutflow 长片续算-'))
const profile = join(root, 'profile')
const cache = join(profile, 'export-queue-v1', 'segments-v1')
const source = join(root, '分段素材.mp4'),
  movie = join(root, '待交付.mp4')
const executablePath = process.env.CUTFLOW_APP
const shots = process.env.CUTFLOW_SEGMENT_SHOT
const errors = []
let app
const cli = process.env.CUTFLOW_CLI
function call(args) {
  const raw = execFileSync(
    cli || process.execPath,
    [...(cli ? [] : [resolve('dist/cli.cjs')]), ...args, '--json'],
    {
      env: { ...process.env, CUTFLOW_SEGMENT_DIR: cache },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const result = JSON.parse(raw)
  assert(result.ok)
  return result.result
}
async function launch() {
  app = await electron.launch({
    executablePath,
    args: [
      '--disable-gpu',
      '--mute-audio',
      '--user-data-dir=' + profile,
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror', (error) => errors.push(error.message))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { source, movie, shots }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.setContentSize(shots ? 1220 : 1060, shots ? 865 : 700)
      if (!shots) win.hide()
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: movie })
      dialog.showMessageBox = async (_, o) => ({ response: o.detail === movie ? 1 : 2 })
      dialog.showMessageBoxSync = () => 1
    },
    { source, movie, shots },
  )
  const press = (name) =>
    page.getByRole('button', { name, exact: true, disabled: false }).first().press('Enter')
  const shot = async (name) => {
    if (shots) await page.locator('dialog').screenshot({ path: join(shots, name + '.png'), scale: 'css' })
  }
  return { page, press, shot }
}
async function quit() {
  await Promise.all([
    app.waitForEvent('close'),
    app.evaluate(({ app }) => {
      setImmediate(() => app.quit())
    }),
  ])
  app = undefined
}
try {
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=30:duration=22',
    '-f',
    'lavfi',
    '-i',
    'sine=duration=22:sample_rate=48000',
    '-c:v',
    'libx264',
    '-threads:v',
    '2',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    source,
  ])
  await writeFile(movie, 'preexisting')
  const first = await launch()
  await first.press('导入素材')
  await first.page.locator('.video-lane .clip').first().waitFor()
  await first.press('导出')
  await first.page.getByLabel('画面尺寸').selectOption('720')
  await first.page.locator('dialog').getByLabel('帧率').first().selectOption('30')
  const hardware = first.page.getByLabel('优先硬件编码')
  if ((await hardware.count()) && (await hardware.isChecked())) await hardware.press('Space')
  await first.page.getByLabel('分段续算').selectOption('10')
  await first.page.getByText('导出前检查通过').waitFor()
  await first.shot('settings')
  await first.press('加入后台队列')
  await first.page.locator('dialog').waitFor({ state: 'detached' })
  await waitForQueue(first.page, ([job]) => {
    if (job?.status === 'done') throw Error('Missed checkpoint')
    return job?.segments?.completed >= 1
  })
  await quit()
  assert.equal(await readFile(movie, 'utf8'), 'preexisting')
  const second = await launch()
  const [paused] = await second.page.evaluate(() => window.cutflow.exportQueue())
  assert.equal(paused.status, 'paused')
  assert.equal(paused.segmentSeconds, 10)
  assert(paused.segments.completed >= 1)
  await second.press('导出队列')
  await second.page.getByText(/上次完成/).waitFor()
  await second.shot('resume')
  await second.press('恢复导出')
  const done = await waitForQueue(second.page, ([job]) => job.status === 'done' && job)
  assert.equal(done.segments.stage, 'complete')
  assert.equal(done.segments.completed, 3)
  assert(done.segments.reused >= paused.segments.completed)
  await second.page.getByText(/分段完成/).waitFor()
  await second.shot('completed')
  const data = await readFile(movie)
  assert(data.length > 1024)
  const project = join(root, 'CLI.cutflow')
  call(['create', project, source, '--fps', '30'])
  const args = ['export', project, '--segment-seconds', '10', '--height', '720', '--fps', '30', '-o']
  const copy = call([...args, join(root, '复用.mp4')])
  assert.equal(copy.segments.stage, 'complete')
  assert.equal(copy.segments.reused, 3)
  assert.equal(copy.segments.audioReused, true)
  const again = call([...args, join(root, '复核.mp4'), '--inspect'])
  assert.equal(again.segments.reused, 3)
  assert.equal(again.inspection.reports[0].duration, 22)
  const before = await second.page.evaluate(() => window.cutflow.cacheUsage())
  assert(before.find((r) => r.kind === 'segments').bytes > 1024)
  await second.page.evaluate(() => window.cutflow.cleanCache('segments'))
  assert.deepEqual(await readdir(cache), [])
  assert.deepEqual(await readFile(movie), data)
  assert.deepEqual(errors, [])
  console.log(
    'Segmented delivery passed · shutdown and resume, preserved original, ' +
      done.segments.reused +
      '/3 checked parts reused, desktop → CLI reuse, QC and cache cleanup',
  )
} finally {
  if (app) await app.close()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
