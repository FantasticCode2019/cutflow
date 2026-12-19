import { waitForQueue } from './wait-for-queue.mjs'
// Use an isolated profile twice. Native dialogs point at private fixtures.
// All renders, queue files, restarts and recovery UI are real.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'cutflow-重启恢复-'))
const executablePath = process.env.CUTFLOW_APP
const inputs = [join(root, '首段.mp4'), join(root, '次段.mp4')]
const movie = join(root, '待恢复视频.mp4')
const profile = join(root, 'profile')
let app
const errors = []
const ff = (...args) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-nostdin', '-xerror', '-v', 'error', ...args])
async function startup() {
  app = await electron.launch({
    executablePath,
    args: ['--disable-gpu', '--user-data-dir=' + profile, ...(executablePath ? [] : [resolve('.')])],
    timeout: 30000,
  })
  const page = await app.firstWindow({ timeout: 30000 })
  page.setDefaultTimeout(30000)
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { root, inputs, movie }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.setContentSize(1200, 780)
      win.hide()
      dialog.showOpenDialog = async (_, options) => ({
        canceled: false,
        filePaths: options.properties.includes('openDirectory') ? [root] : inputs,
      })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: movie })
      dialog.showMessageBoxSync = () => 1
      let answers = 0
      dialog.showMessageBox = async (_, options) => {
        if (options.detail !== movie) throw Error('Unexpected overwrite request')
        return { response: answers++ }
      }
    },
    { root, inputs, movie },
  )
  await page.locator('.queue-button').waitFor({ state: 'attached' })
  return page
}
async function quit() {
  const child = app.process()
  await Promise.all([
    app.waitForEvent('close', { timeout: 30000 }),
    app.evaluate(({ app }) => {
      setImmediate(() => app.quit())
    }),
  ])
  assert.equal(child.exitCode, 0)
  app = undefined
}
try {
  for (const [i, path] of inputs.entries()) {
    const d = i ? 6 : 1
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=640x360:r=30:d=' + d,
      '-f',
      'lavfi',
      '-i',
      'sine=d=' + d,
      '-c:v',
      'libx264',
      '-threads:v',
      '3',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      path,
    )
  }
  await writeFile(movie, 'previous movie')
  const first = await startup()
  const [batchId, clipId] = await first.evaluate(async () => {
    const api = window.cutflow
    const assets = await api.pick(0)
    const project = {
      version: 1,
      revision: 0,
      name: '双素材',
      ratio: '16:9',
      assets,
      sequence: assets.map((a) => a.id),
      operations: [],
    }
    const common = {
      project,
      quality: 720,
      platform: 'current',
      frames: {},
      encoding: { fps: 29.97, codec: 'h264', quality: 'standard', macHardware: false },
    }
    return [
      await api.enqueueExport({ ...common, mode: 'batch' }),
      await api.enqueueExport({ ...common, mode: 'flat', selection: [0.15, 0.75] }),
    ]
  })
  const batch = await waitForQueue(first, ([job, next]) => {
    if (job.status === 'done') throw Error('Batch finished before shutdown')
    return job.completed === 1 && next.status === 'waiting' ? job : false
  })
  const preserved = join(batch.directory, '001-首段.mp4')
  const before = await stat(preserved, { bigint: true })
  await quit()
  assert.deepEqual(await readdir(batch.directory), ['001-首段.mp4'])
  assert.equal(await readFile(movie, 'utf8'), 'previous movie')
  const second = await startup()
  const list = () => second.evaluate(() => window.cutflow.exportQueue())
  const jobs = await list()
  assert.deepEqual(
    jobs.map((j) => j.status),
    ['paused', 'paused'],
  )
  assert.deepEqual(
    jobs.map((j) => j.id),
    [batchId, clipId],
  )
  assert.equal(jobs[0].completed, 1)
  assert.equal(jobs[0].total, 2)
  assert.deepEqual(jobs[1].selection, [0.15, 0.75])
  await second.locator('.queue-button').filter({ hasText: '待恢复 2' }).press('Enter')
  const row = (id) => second.locator('[data-queue-id="' + id + '"]')
  const resume = async (id) => row(id).locator('button[data-action=resume]:enabled').press('Enter')
  assert.match(await row(clipId).innerText(), /选区 00:00.15 – 00:00.75/)
  assert.match(await row(batchId).innerText(), /已完成 1 \/ 2/)
  await resume(clipId)
  await row(clipId).locator('button[data-action=resume]:enabled').waitFor()
  assert.equal(await readFile(movie, 'utf8'), 'previous movie')
  assert((await list()).every((j) => j.status === 'paused'))
  await resume(clipId)
  await resume(batchId)
  await waitForQueue(second, (jobs) => jobs.length === 2 && jobs.every((j) => j.status === 'done'))
  const restored = (await list()).find((j) => j.id === clipId)
  assert.equal(JSON.parse(await readFile(restored.path, 'utf8')).clips[0].src, '待恢复视频.mp4')
  const after = await stat(preserved, { bigint: true })
  assert.equal(before.ino, after.ino)
  assert.equal(before.mtimeNs, after.mtimeNs)
  assert.deepEqual((await readdir(batch.directory)).sort(), ['001-首段.mp4', '002-次段.mp4'])
  for (const path of [movie, preserved, join(batch.directory, '002-次段.mp4')])
    ff('-i', path, '-f', 'null', '-')
  const info = JSON.parse(
    execFileSync(
      process.env.CUTFLOW_FFPROBE || 'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=avg_frame_rate,nb_frames',
        '-of',
        'json',
        movie,
      ],
      { encoding: 'utf8' },
    ),
  )
  assert.equal(info.streams[0].avg_frame_rate, '30000/1001')
  assert.equal(info.streams[0].nb_frames, '18')
  await quit()
  assert.deepEqual(await readdir(join(profile, 'export-queue-v1')), [])
  assert.deepEqual(errors, [])
  console.log(
    'Restart recovery passed: batch checkpoint, matching file reuse, overwrite refusal and explicit approval, 29.97 fps selection and flat JSON.',
  )
} finally {
  if (app) await app.close().catch(() => {})
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
