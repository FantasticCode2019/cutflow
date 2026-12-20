import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { frameClock, type Encoding } from '../src/core/encoding'
import { resolveOutput } from '../src/desktop/media/output'
import { binary } from '../src/desktop/media/runtime'
import { IncompatibleSegments, joinSegments } from '../src/desktop/segmentMux'
import { videoArgs } from '../src/desktop/videoArgs'

const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args], { maxBuffer: 4 * 1024 * 1024 })
const decodeVideo = (path: string) =>
  ff('-i', path, '-fps_mode', 'passthrough', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-')
const decodeAudio = (path: string) => ff('-i', path, '-map', '0:a:0', '-f', 's16le', '-')
const signal = () => AbortSignal.timeout(30_000)
const name = (s: string) => createHash('sha256').update(s).digest('hex') + '.mp4'
const size = { width: 128, height: 72 }

async function fixture(t: TestContext, fps: number, codec: Encoding['codec']) {
  const dir = await mkdtemp(join(tmpdir(), "cutflow 合并 ' # -"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cache = join(dir, 'cache')
  await mkdir(cache)
  const audio = join(dir, '音频.m4a')
  const destination = join(dir, '成片.mp4')
  const clock = frameClock(fps)
  const encoding = { fps, codec, quality: 'standard' as const }
  const [ticks, scale] = clock.timeBase.split('/').map(Number)
  const part = (frames: number, tag: string, extra: string[] = []) => {
    const file = join(cache, name(tag))
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=128x72:r=' + clock.rate,
      '-frames:v',
      String(frames),
      ...videoArgs(encoding, clock, false),
      '-bf',
      '0',
      '-video_track_timescale',
      String(scale),
      ...extra,
      file,
    )
    return file
  }
  const first = part(7, 'first')
  const last = part(1, 'last')
  const files = [first, last, first, first, last]
  const count = 23
  // A non-frame-aligned ending on the full timeline and a selection with
  // a nonzero origin both exercise independent audio sample rounding.
  const duration = count / clock.fps + 0.002
  const clips = [
    {
      assetId: 'a',
      in: 0,
      out: duration,
      sourceStart: 0,
      sourceEnd: duration,
      start: 0,
      end: duration,
      speed: 1,
      volume: 1,
      zoom: 1,
      opIds: [],
    },
  ]
  const output = resolveOutput({ clips, duration: fps === 35 ? duration : 2 }, size, {
    encoding,
    selection: fps === 35 ? undefined : [1 / clock.fps, (1 + count) / clock.fps],
  })
  const samples = output.audioWindow
    ? output.audioWindow.after - output.audioWindow.first
    : Math.round(duration * 48_000)
  ff(
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.15*sin(2*PI*t*(350+950*t)):s=48000:d=2',
    '-af',
    'atrim=end_sample=' + samples,
    '-ac',
    '2',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movie_timescale',
    '48000',
    audio,
  )
  return { cache, dir, files, audio, destination, output, part, ticks, count, samples }
}

for (const [fps, codec] of [
  [35, 'h264'],
  [29.97, 'h264'],
  [59.94, 'hevc'],
] as const) {
  test(`segment mux preserves every ${codec} frame at ${fps} fps, a single AAC priming edit and a one-frame tail`, async (t) => {
    const { files, audio, destination, output, ticks, count, samples } = await fixture(t, fps, codec)
    const fractions: number[] = []
    await joinSegments(files, audio, destination, output, signal(), (v) => fractions.push(v))
    assert.equal(fractions.at(-1), 1)
    assert.deepEqual(
      fractions,
      [...new Set(fractions)].sort((a, b) => a - b),
    )
    const decoded = new Map([...new Set(files)].map((file) => [file, decodeVideo(file)]))
    assert.ok(decodeVideo(destination).equals(Buffer.concat(files.map((file) => decoded.get(file)!))))
    assert.ok(decodeAudio(destination).equals(decodeAudio(audio)))
    const { packets, streams } = JSON.parse(
      execFileSync(
        binary('ffprobe'),
        [
          '-v',
          'error',
          '-show_packets',
          '-show_entries',
          'stream=codec_tag_string,duration_ts:packet=stream_index,pts,dts,duration',
          '-of',
          'json',
          destination,
        ],
        { encoding: 'utf8' },
      ),
    )
    const video = packets.filter((p: { stream_index: number }) => p.stream_index === 0)
    const sound = packets.filter((p: { stream_index: number }) => p.stream_index === 1)
    assert.equal(video.length, count)
    for (const [index, packet] of video.entries()) {
      assert.equal(packet.pts, index * ticks)
      assert.equal(packet.dts, index * ticks)
      assert.equal(packet.duration, ticks)
    }
    assert.equal(streams[0].codec_tag_string, codec === 'hevc' ? 'hvc1' : 'avc1')
    assert.equal(streams[1].duration_ts, samples)
    assert.equal(sound[0].pts, -1024)
    assert.equal(sound[1].pts, 0)
  })
}

test('segment mux rejects mixed parameter sets, mismatched clocks and unsafe paths, and cleans interrupted joins', async (t) => {
  const { cache, dir, files, audio, destination, part, output } = await fixture(t, 29.97, 'h264')
  const changed = part(7, 'changed', ['-profile:v', 'baseline'])
  await writeFile(destination, 'previous output')
  const before = (await readdir(dir, { recursive: true })).sort()
  const mux = (list: string[]) => joinSegments(list, audio, destination, output, signal())
  await assert.rejects(mux([]), /缺少/)
  await assert.rejects(mux([join(cache, "x.mp4'\nfile 'x.mp4")]), /文件名/)
  await assert.rejects(mux([files[0], join(dir, name('redirect'))]), /文件名/)
  await assert.rejects(joinSegments(files, audio, files[0], output, signal()), /文件无效/)
  await assert.rejects(joinSegments(files, audio, audio, output, signal()), /文件无效/)
  await assert.rejects(mux([changed, ...files.slice(1)]), IncompatibleSegments)
  await assert.rejects(mux(files.slice(1)), IncompatibleSegments)
  const { first, after } = output.audioWindow!
  await assert.rejects(
    joinSegments(
      files,
      audio,
      destination,
      { ...output, audioWindow: { first, after: after + 1 } },
      signal(),
    ),
    IncompatibleSegments,
  )
  const controller = new AbortController()
  const trace = channel('tracing:child_process.spawn:start')
  const cancel = (event: unknown) => {
    const { process } = event as { process: { spawnargs: string[] } }
    if (process.spawnargs.includes('concat')) queueMicrotask(() => controller.abort())
  }
  trace.subscribe(cancel)
  try {
    await assert.rejects(joinSegments(files, audio, destination, output, controller.signal), {
      name: 'AbortError',
    })
  } finally {
    trace.unsubscribe(cancel)
  }
  assert.equal(await readFile(destination, 'utf8'), 'previous output')
  assert.deepEqual((await readdir(dir, { recursive: true })).sort(), before)
})
