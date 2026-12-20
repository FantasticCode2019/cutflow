import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile, mkdir, stat } from 'node:fs/promises'
import { cpus, tmpdir, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { measureScrub, observePresentation } from './mac-frame-latency.mjs'

assert(process.platform === 'darwin' && process.arch === 'arm64', 'Apple Silicon Mac required')
const executablePath = process.env.CUTFLOW_APP
assert(executablePath, 'Set CUTFLOW_APP to the executable inside the built app')
const resources = resolve(executablePath, '../../Resources')
const bin = join(resources, 'bin/darwin-arm64')
const ffmpeg = (...args) =>
  execFileSync(join(bin, 'ffmpeg'), ['-hide_banner', '-v', 'error', '-nostdin', ...args])
const info = (...args) =>
  JSON.parse(execFileSync(join(bin, 'ffprobe'), ['-v', 'error', '-of', 'json', ...args]))
const quick = process.argv.includes('--quick')
const staggered = process.argv.includes('--offsets')
const visible = process.argv.includes('--visible')
const independent = process.argv.includes('--independent')
const root = await mkdtemp(join(tmpdir(), 'cutflow-perf-'))
const report = resolve(
  process.env.CUTFLOW_REPORT ||
    'release/mac-' +
      (quick ? 'quick' : 'performance') +
      (staggered ? '-offsets' : '') +
      (visible ? '-visible' : '') +
      (independent ? '-independent' : '') +
      '.json',
)
const data = {
  date: new Date().toISOString(),
  macOS: execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
  cpu: cpus()[0].model,
  cores: cpus().length,
  ramGiB: totalmem() / 2 ** 30,
  quick,
  visible,
  independent,
  tests: [],
}
const save = () => writeFile(report, JSON.stringify(data, null, 2) + '\n')
const strip = join(root, 'cycle.mp4')
const screen = join(root, '可变帧率 一小时.mp4')
const uhd = join(root, '长关键帧 4K.mp4')

const cameras = Array.from({ length: 4 }, (_, i) => join(root, '机位-' + i + '.mp4'))
async function fixtures() {
  // One animated pane, a static background and a flash every 2 s. The last
  // frame of each cycle is retained so stream_loop advances exactly 16 s.
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'color=0x152737:s=1280x720:r=30:d=16',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=224x126:r=30:d=16',
    '-filter_complex',
    "[0:v][1:v]overlay=120:150,drawgrid=width=192:height=80:color=white@0.08,drawbox=x=0:y=0:w=64:h=64:c=white:t=fill:enable='between(mod(t,2),0.5,0.59)',select='lt(mod(n,60),30)+not(mod(n,2))+eq(mod(n,60),59)'",
    '-fps_mode',
    'vfr',
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-threads',
    '3',
    '-g',
    '92',
    '-crf',
    '31',
    '-pix_fmt',
    'yuv420p',
    strip,
  )
  ffmpeg(
    '-stream_loop',
    '224',
    '-i',
    strip,
    '-f',
    'lavfi',
    '-i',
    "sine=frequency=1000:sample_rate=48000:samples_per_frame=480:duration=3600,volume='between(mod(t,2),0.5,0.59)':eval=frame",
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-movflags',
    '+faststart',
    screen,
  )
  const durations = info(
    '-select_streams',
    'v',
    '-read_intervals',
    '%+4',
    '-show_entries',
    'packet=duration_time,pts_time',
    screen,
  )
    .packets.map((p) => Number(p.pts_time))
    .sort((a, b) => a - b)
  data.intervalsMs = [
    ...new Set(durations.slice(1).map((v, i) => Math.round((v - durations[i]) * 1000))),
  ].sort()
  assert(data.intervalsMs.includes(33) && data.intervalsMs.includes(67))
  if (independent) {
    for (const [i, path] of cameras.entries()) {
      const tile = join(root, '循环-' + i + '.mp4')
      ffmpeg(
        '-i',
        strip,
        '-vf',
        'hue=h=' +
          (i + 1) * 62 +
          ',drawbox=x=' +
          (300 + i * 160) +
          ':y=256:w=98:h=144:c=' +
          ['purple', 'green', 'yellow', 'blue'][i] +
          ':t=fill',
        '-fps_mode',
        'vfr',
        '-threads',
        '2',
        '-g',
        '92',
        '-sc_threshold',
        '0',
        '-preset',
        'veryfast',
        '-crf',
        '29',
        '-c:v',
        'libx264',
        tile,
      )
      ffmpeg('-stream_loop', '225', '-i', tile, '-t', '3600', '-c', 'copy', '-movflags', '+faststart', path)
    }
    data.cameraBytes = await Promise.all(cameras.map(async (f) => (await stat(f)).size))
  } else
    ffmpeg(
      '-stream_loop',
      '-1',
      '-i',
      join(resources, 'samples/veo_sea.mp4'),
      '-t',
      '20',
      '-vf',
      'scale=3840:2160,fps=30',
      '-an',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-threads',
      '4',
      '-preset',
      'ultrafast',
      '-g',
      '240',
      '-sc_threshold',
      '0',
      '-crf',
      '21',
      uhd,
    )
  for (const file of independent ? [screen] : [screen, uhd]) {
    const {
      streams: [s],
    } = info(
      '-select_streams',
      'v',
      '-show_entries',
      'stream=width,height,duration,nb_frames,avg_frame_rate',
      file,
    )
    assert(Math.abs(s.duration - (file === screen ? 3600 : 20)) < 0.04)
    const keyframes = info(
      '-select_streams',
      'v',
      '-read_intervals',
      '%+17',
      '-show_entries',
      'packet=pts_time,flags',
      file,
    )
      .packets.filter((p) => p.flags.includes('K'))
      .map((p) => Number(p.pts_time))
    data[file === screen ? 'screen' : 'uhd'] = { ...s, keyframes, bytes: (await stat(file)).size }
  }
  console.log('fixtures', data.screen, data.uhd)
}

function project(path, layers, duration) {
  return {
    version: 1,
    revision: 0,
    name: 'Mac perf',
    ratio: '16:9',
    assets: [{ id: 'source', path }],
    sequence: ['source'],
    operations: Array.from({ length: layers }, (_, i) => ({
      id: 'shot-' + i,
      kind: 'overlay',
      status: 'applied',
      assetId: 'source',
      start: 0,
      end: duration,
      layer: { track: i + 1, x: i % 2 ? 75 : 25, y: i < 2 ? 75 : 25, scale: 32, rotation: 0, opacity: 100 },
    })),
  }
}

async function play(app, page, seconds, result) {
  const sample = async () => {
    const { videos, shared } = await page.evaluate(() => ({
      shared: window.sharedFrames(),
      videos: window.streams().map((v) => {
        const { totalVideoFrames, droppedVideoFrames } = v.getVideoPlaybackQuality()
        return { time: v.currentTime, frames: totalVideoFrames, drops: droppedVideoFrames, paused: v.paused }
      }),
    }))
    const workingSetKiB = await app.evaluate(({ app }) =>
      app.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0),
    )
    return { wall: Date.now(), workingSetKiB, videos, shared }
  }
  const start = await sample()
  result.samples = [start]
  await page.getByTitle('播放 Space', { exact: true }).click()
  console.log('Playback started for', seconds, 'seconds')
  for (;;) {
    await delay(quick ? 1000 : 5000)
    const next = await sample()
    const dt = next.videos[0].time - start.videos[0].time
    result.samples.push(next)
    assert.equal(next.videos.length, start.videos.length)
    assert.equal(next.shared.length, start.shared.length)
    for (const [i, layer] of next.shared.entries()) {
      assert(layer.draws > result.samples.at(-2).shared[i].draws, 'Shared layer stopped drawing')
      assert(Math.abs(layer.time - next.videos[0].time) < 0.25, 'Shared layer is stale')
    }
    assert(
      next.videos.every((v) => !v.paused),
      'Playback interrupted',
    )
    if (dt >= seconds) break
    assert((next.wall - start.wall) / 1000 < seconds + 45, 'Playback stalled')
    if (result.samples.length % 12 === 0) {
      console.log(
        'Played',
        dt.toFixed(2),
        'seconds, main drops',
        next.videos[0].drops - start.videos[0].drops,
      )
      await save()
    }
  }
  await page.getByTitle('暂停 Space', { exact: true }).click()
  const end = result.samples.at(-1)
  result.playback = {
    seconds: end.videos[0].time - start.videos[0].time,
    wallSeconds: (end.wall - start.wall) / 1000,
    peakWorkingSetMiB: Math.round(Math.max(...result.samples.map((s) => s.workingSetKiB)) / 1024),
    sharedDraws: end.shared.map((layer, i) => layer.draws - start.shared[i].draws),
    tracks: end.videos.map((v, i) => {
      const frames = v.frames - start.videos[i].frames
      const drops = v.drops - start.videos[i].drops
      assert(frames > 0)
      return { frames, drops, dropRate: drops / frames }
    }),
  }
  console.log('Playback complete', result.playback)
}

async function measure(file, cache) {
  const isScreen = file === screen
  const layers = isScreen ? 4 : 0
  const source = isScreen ? data.screen : data.uhd
  const run = { clip: isScreen ? 'screen' : 'uhd', cache, seeks: [] }
  const profile = join(root, run.clip)
  const path = join(root, '时间线.cutflow')
  const doc = project(file, layers, Number(source.duration))
  // This control uses the same file for all tracks, but no two layers
  // request the same frame. A decoder must stay active for each clock.
  if (independent) {
    for (const [i, op] of doc.operations.entries()) {
      op.assetId = 'camera-' + i
      doc.assets.push({ id: op.assetId, path: cameras[i] })
    }
    for (let start = 4; start < 3599; start += 4)
      doc.operations.push({ id: 'cut-' + start, kind: 'split', start, end: start, status: 'applied' })
  }
  if (isScreen && staggered) {
    run.offsets = [0, 0.5, 1, 1.5, 2]
    for (const [index, op] of doc.operations.entries()) {
      op.mediaOffset = run.offsets[index + 1]
      op.end -= op.mediaOffset
    }
  }
  await writeFile(path, JSON.stringify(doc))
  const app = await electron.launch({
    executablePath,
    args: ['--mute-audio', '--user-data-dir=' + profile, '--disable-backgrounding-occluded-windows'],
  })
  const errors = []
  try {
    const page = await app.firstWindow()
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(45000)
    data.version = await app.evaluate(
      ({ app, BrowserWindow, dialog }, { path, visible }) => {
        dialog.showOpenDialog = async () => ({ filePaths: [path], canceled: false })
        dialog.showMessageBoxSync = () => 1
        const win = BrowserWindow.getAllWindows()[0]
        win.webContents.setBackgroundThrottling(false)
        if (!visible) win.hide()
        return app.getVersion()
      },
      { path, visible },
    )
    await page.evaluate((offsets) => {
      // Observe completed canvas writes in the test process only. A mirror
      // has no decoder of its own and must not be counted as zero drops.
      const paints = new WeakMap()
      const draw = CanvasRenderingContext2D.prototype.drawImage
      CanvasRenderingContext2D.prototype.drawImage = function (...args) {
        const result = draw.apply(this, args)
        const source = args[0]
        if (
          source instanceof HTMLVideoElement &&
          this.canvas.parentElement?.classList.contains('preview-layer')
        ) {
          paints.set(this.canvas, {
            draws: (paints.get(this.canvas)?.draws ?? 0) + 1,
            time: source.currentTime,
          })
        }
        return result
      }
      window.sharedFrames = () =>
        Array.from(document.querySelectorAll('.preview-layer:not([hidden]) canvas'), (c) => paints.get(c))
      window.streams = () => [
        ...[...document.querySelectorAll('.screen > video')].filter((v) => v.style.visibility === 'visible'),
        ...document.querySelectorAll('.preview-layer:not([hidden]) video[src]:not([hidden])'),
      ]
      window.settled = ({ n, target }) => {
        const inputs = window.streams(),
          layers = window.sharedFrames()
        return (
          inputs.length + layers.length === n &&
          inputs.every(
            (v, i) =>
              v.videoWidth &&
              v.readyState >= 2 &&
              !v.seeking &&
              Math.abs(v.currentTime - target - (offsets?.[i] ?? 0)) < 0.15,
          ) &&
          layers.every((p) => p && Math.abs(p.time - target) < 0.15)
        )
      }
    }, run.offsets)
    const open = page.getByTitle('打开工程 ⌘/Ctrl O', { exact: true })
    await open.waitFor()
    await open.evaluate(observePresentation)
    const start = performance.now()
    await open.click()
    await page.waitForFunction((args) => window.settled(args), { n: layers + 1, target: 0 })
    // Preserve the original all-layer readiness metric for existing reports.
    run.firstFrameMs = Math.round(performance.now() - start)
    run.firstPresentation = await (await page.waitForFunction(() => window.firstPresentation)).jsonValue()
    assert(run.firstPresentation.ms >= 0 && Math.abs(run.firstPresentation.mediaTime) < 0.068)
    run.width = await page.evaluate(() => window.streams()[0].videoWidth)
    assert.equal(run.width, 1280)
    run.decoders = await page.evaluate(() => window.streams().length)
    run.sharedLayers = await page.evaluate(() => window.sharedFrames().length)
    if (run.offsets || independent) assert.equal(run.decoders, layers + 1)
    if (independent) {
      run.clips = await page.locator('.video-lane .clip').count()
      assert.equal(run.clips, 900)
      assert.equal(await page.evaluate(() => new Set(window.streams().map((v) => v.currentSrc)).size), 5)
    }
    const ruler = await page.locator('.ruler').boundingBox()
    await page.keyboard.down('Alt')
    try {
      for (let i = 0; i < 30; i++) {
        const fraction = (((i * 37 + 61) % 94) + 3) / 100
        const x = Math.round(ruler.x + ruler.width * fraction)
        const target = ((x - ruler.x) / ruler.width) * Number(source.duration)
        const t = performance.now()
        await page.mouse.click(x, ruler.y + 8)
        await page.waitForFunction(
          (args) => window.settled(args),
          { target, n: layers + 1 },
          { timeout: 7000 },
        )
        run.seeks.push({ target, ms: Math.round(performance.now() - t) })
      }
      run.scrub = await measureScrub(
        page,
        ruler,
        Number(source.duration),
        layers,
        quick,
        run.seeks.at(-1).target,
      )
    } finally {
      await page.keyboard.up('Alt')
    }
    run.p95Ms = run.seeks.map((x) => x.ms).sort((a, b) => a - b)[Math.ceil(run.seeks.length * 0.95) - 1]
    data.tests.push(run)
    console.log(
      run.clip,
      cache,
      'all layers ready (ms)',
      run.firstFrameMs,
      'first presentation (ms)',
      run.firstPresentation.ms,
      'seek P95 (ms)',
      run.p95Ms,
      'scrub P50/P95 (ms)',
      run.scrub.p50Ms,
      run.scrub.p95Ms,
      'matched moves',
      run.scrub.presented + '/' + run.scrub.samples.length,
      'decoders',
      run.decoders,
      'shared',
      run.sharedLayers,
    )
    await save()
    if (isScreen && cache === 'warm') await play(app, page, quick ? 5 : independent ? 60 : 600, run)
    if (independent) {
      run.canvasPixels = await page.evaluate(() =>
        [...document.querySelectorAll('.lane canvas')].reduce((s, c) => s + c.width * c.height, 0),
      )
      run.workingSetMiB = await app.evaluate(({ app }) =>
        Math.round(app.getAppMetrics().reduce((s, m) => s + m.memory.workingSetSize, 0) / 1024),
      )
      console.log('Dense timeline', run.clips, run.canvasPixels, 'pixels', run.workingSetMiB, 'MiB')
      // At maximum zoom a cut has room for an image. Visit both ends
      // and check that observation releases the previous viewport.
      if (cache === 'warm' && run.canvasPixels === 0) {
        await page.getByLabel('时间线缩放').press('End')
        run.zoomed = []
        for (const end of [false, true]) {
          await page.locator('.scrubber').evaluate((el, end) => {
            el.scrollLeft = end ? el.scrollWidth : 0
          }, end)
          await page.waitForFunction((end) => {
            const thumbs = [...document.querySelectorAll('.video-lane .clip canvas')]
            return (
              thumbs.length === 900 &&
              thumbs.at(end ? -3 : 2).width > 0 &&
              thumbs.at(end ? 2 : -3).width === 0
            )
          }, end)
          const drawn = await page
            .locator('.video-lane .clip canvas')
            .evaluateAll((els) => els.filter((c) => c.width).length)
          assert(drawn > 0 && drawn < 200)
          run.zoomed.push(drawn)
        }
      }
    }
    assert.deepEqual(errors, [])
    await save()
  } catch (e) {
    console.error(
      errors,
      await app
        .windows()[0]
        ?.evaluate(() => ({
          text: document.body.innerText.slice(-500),
          streams: window.streams?.().map((v) => [v.readyState, v.currentTime, v.seeking, v.error?.message]),
        }))
        .catch(() => {}),
    )
    throw e
  } finally {
    await app.close()
  }
}

// Measure muxed content, not just the difference between track durations.
// The white marker is outside the four corner insets. The tone starts at
// exactly the same source time. Preserve presentation timestamps on decode.
function syncPoint(file, start) {
  const read = ['-ss', String(start), '-i', file, '-t', '1.25']
  const stats = ffmpeg(
    ...read,
    '-an',
    '-vf',
    'crop=32:32:0:0,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-',
    '-f',
    'null',
    '-',
  ).toString()
  const frames = [...stats.matchAll(/pts_time:([0-9.-]+)\s+lavfi.signalstats.YAVG=([0-9.]+)/g)]
  const white = frames.find(([, , luma]) => Number(luma) > 180)
  assert(white, 'Flash missing')
  const videoMs = Number(white[1]) * 1000
  const raw = ffmpeg(...read, '-vn', '-af', 'aresample=48000:first_pts=0', '-ac', '1', '-f', 's16le', '-')
  const samples = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2)
  const sample = samples.findIndex((v) => Math.abs(v) > 1000)
  const audioMs = sample / 48
  assert(Math.abs(videoMs - 500) < 100 && Math.abs(audioMs - 500) < 100, 'Missing or unexpected sync marker')
  return { videoMs, audioMs, offsetMs: videoMs - audioMs }
}

async function checkSync() {
  const app = await electron.launch({
    executablePath,
    args: ['--mute-audio', '--user-data-dir=' + join(root, 'alignment')],
  })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, dialog }, path) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.hide()
      dialog.showOpenDialog = async () => ({ filePaths: [path], canceled: false })
      dialog.showMessageBoxSync = () => 1
    }, screen)
    await page.waitForFunction(() => !!window.cutflow)
    const [asset] = await page.evaluate(() => window.cutflow.pick(0))
    data.sync = []
    for (const start of [0, 1800, 3598]) {
      const clip = project(screen, 4, 1.5)
      clip.assets = [asset]
      clip.sequence = [asset.id]
      // Only the primary video carries audio. Use short inserts from the
      // start of the same file to avoid decoding the entire overlay source.
      for (const op of clip.operations) op.assetId = asset.id
      clip.ranges = [{ in: start, out: start + 1.5 }]
      const path = join(root, '同步-' + start + '.mp4')
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      }, path)
      const began = performance.now()
      const file = await page.evaluate((p) => window.cutflow.exportVideo(p, 720, {}), clip)
      const exportMs = Math.round(performance.now() - began)
      assert.equal(file, path)
      const point = { start, exportMs, input: syncPoint(screen, start), output: syncPoint(path, 0) }
      console.log('A/V alignment', point)
      data.sync.push(point)
      await save()
      assert(
        Math.abs(point.output.offsetMs - point.input.offsetMs) <= 1000 / 30 + 1,
        'A/V drift exceeds one output frame',
      )
    }
  } finally {
    await app.close()
  }
}

try {
  await mkdir(resolve(report, '..'), { recursive: true })
  await fixtures()
  for (const file of independent ? [screen] : [uhd, screen])
    for (const cache of ['cold', 'warm']) await measure(file, cache)
  await checkSync()
  console.log('Report', report)
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
