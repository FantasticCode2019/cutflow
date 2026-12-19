import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const executablePath = process.env.CUTFLOW_APP
const sentinel = 'previous export'

async function startExport() {
  const api = window.cutflow
  const video = (await api.demo()).find((a) => a.kind === 'video' && !a.still && a.duration > 0)
  if (!video) throw Error('No video in demo')
  const project = {
    version: 1,
    revision: 1,
    name: 'Shutdown',
    ratio: '16:9',
    assets: [video],
    sequence: Array(Math.ceil(60 / video.duration)).fill(video.id),
    operations: [],
  }
  const encoding = { fps: 60, codec: 'h264', quality: 'high', macHardware: false }
  // Zero is emitted before FFmpeg starts. Wait for an actual encoded timestamp.
  const started = new Promise((resolve) => {
    api.onProgress((fraction) => {
      if (fraction > 0 && fraction < 0.99) resolve()
    })
  })
  const finished = api.exportVideo(project, 1080, {}, 'current', false, encoding).then(() => {
    throw Error('Export ended before shutdown')
  })
  await Promise.race([started, finished])
}

async function checkShutdown(mode) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-shutdown-'))
  const output = join(dir, 'output')
  const file = join(output, 'movie.mp4')
  let app, child
  try {
    await mkdir(output)
    await writeFile(file, sentinel)
    app = await electron.launch({
      executablePath,
      args: [
        '--disable-gpu',
        '--user-data-dir=' + join(dir, 'profile'),
        ...(executablePath ? [] : [resolve('.')]),
      ],
      timeout: 30000,
    })
    // Playwright disposes its Electron dispatcher on close.
    child = app.process()
    const page = await app.firstWindow({ timeout: 30000 })
    await app.evaluate(({ BrowserWindow, dialog }, filePath) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.hide()
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      dialog.showMessageBoxSync = () => 1
    }, file)
    await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 30000 })
    if (mode !== 'idle') {
      const timeout = new Promise((_, reject) => {
        setTimeout(() => reject(Error('No foreground render progress')), 120000).unref()
      })
      await Promise.race([page.evaluate(startExport), timeout])
      assert.ok(
        (await readdir(output)).some((name) => name.startsWith('.cutflow-')),
        'No active render',
      )
    }

    await Promise.all([
      app.waitForEvent('close', { timeout: 30000 }),
      app.evaluate(({ app, BrowserWindow }, mode) => {
        setImmediate(() => {
          if (mode === 'last window') BrowserWindow.getAllWindows()[0].close()
          else app.quit()
        })
      }, mode),
    ])
    assert.equal(child.exitCode, 0)
    assert.equal(await readFile(file, 'utf8'), sentinel)
    assert.deepEqual(await readdir(output), ['movie.mp4'])
    console.log('Desktop shutdown passed for', mode)
  } finally {
    // A timed out shutdown must not hang CI in a second app.quit().
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill('SIGKILL')
      await exited
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
}

await checkShutdown('idle')
await checkShutdown('last window')
await checkShutdown('app.quit')
