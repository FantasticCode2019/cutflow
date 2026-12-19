import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-playback-'))
const executablePath = process.env.CUTFLOW_APP
const project = join(dir, 'playback.cutflow')
let app
try {
  const assets = [
    ['picture', 'color=c=blue:s=320x180:r=30:d=8', 'mp4'],
    ['song', 'sine=frequency=440:duration=1.5', 'wav'],
    ['next', 'sine=frequency=660:duration=2', 'wav'],
  ].map(([id, input, ext]) => {
    const path = join(dir, id + '.' + ext)
    execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      input,
      path,
    ])
    return { id, path }
  })
  const operations = [
    [0, 2, 'song', 0.5, 0.25],
    [2, 4, 'next', 0.25, 0.75],
    [1.4, 3.4, 'song', 0.125, 0.4],
    ...Array.from({ length: 100 }, (_, i) => [5 + i * 0.03, 5 + (i + 1) * 0.03, 'song', 0, 0.6]),
  ].map(([start, end, assetId, mediaOffset, value], i) => ({
    id: 'music-' + i,
    kind: 'music',
    status: 'applied',
    start,
    end,
    assetId,
    mediaOffset,
    value,
  }))
  await writeFile(
    project,
    JSON.stringify({
      version: 2,
      revision: 1,
      name: 'Playback',
      ratio: '16:9',
      assets,
      sequence: ['picture'],
      operations,
    }),
  )
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await app.evaluate(({ dialog }, project) => {
    dialog.showOpenDialog = async () => ({ filePaths: [project] })
  }, project)
  await page.evaluate(() => {
    const channels = []
    window.Audio = class extends Audio {
      constructor(...args) {
        super(...args)
        channels.push(this)
      }
    }
    window.channels = () => channels.filter((el) => el.hasAttribute('src'))
  })
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const seek = async (time) => {
    const ruler = page.locator('.ruler')
    const { width } = await ruler.boundingBox()
    await ruler.click({ position: { x: (width * time) / 8, y: 8 }, modifiers: ['Alt'] })
  }
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.music-lane .cue').last().waitFor()
  assert.equal(await page.locator('.music-lane .cue').count(), operations.length)
  // Two simultaneous beds, one preloaded song and no decoder per future edit.
  await page.waitForFunction(
    () =>
      window.channels().length === 3 &&
      window.channels().every((a) => a.loop && a.paused && a.readyState >= 2 && !a.seeking),
  )
  const checkOverlap = () =>
    page.waitForFunction(() => {
      const channels = window.channels()
      return (
        channels.some((a) => a.volume === 0.25 && Math.abs(a.currentTime - 0.75) < 0.05) &&
        channels.some((a) => a.volume === 0.4 && Math.abs(a.currentTime - 0.475) < 0.05)
      )
    })
  await seek(1.75)
  await checkOverlap()
  await click('播放 Space')
  await page.waitForFunction(() => {
    const playing = window.channels().filter((a) => !a.paused)
    return (
      playing.length === 2 &&
      playing.some((a) => a.volume === 0.75 && a.currentTime > 0.35) &&
      playing.some((a) => a.volume === 0.4)
    )
  })
  await click('暂停 Space')
  assert.ok(await page.evaluate(() => window.channels().every((a) => a.paused)))
  await seek(6.25)
  await page.waitForFunction(() => window.channels().some((a) => a.volume === 0.6 && a.currentTime < 0.04))
  await seek(1.75)
  await checkOverlap()
  await click('预览静音')
  await page.waitForFunction(() => window.channels().length === 0)
  await click('取消预览静音')
  await checkOverlap()
  assert.deepEqual(errors, [])
  console.log(
    'Music decoder reuse, simultaneous playback, looping offsets, song changes, seeks and mute passed',
  )
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
