import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkQuality, frameSize, type Quality } from '../src/core/bridge'
import { blank, checkProject } from '../src/core/document'
import { defaultEncoding, frameClock, validateEncoding, type Encoding } from '../src/core/encoding'
import { videoArgs } from '../src/desktop/videoArgs'
import { binary, prepare, probe, render } from '../src/desktop/media'

test('export presets validate IPC scalars, discard unknown properties and preserve previous defaults', () => {
  assert.deepEqual(validateEncoding(), { fps: 30, codec: 'h264', quality: 'high' })
  for (const fps of [23.976, ...Array.from({ length: 37 }, (_, i) => 24 + i), 29.97, 59.94]) {
    const expected = { ...defaultEncoding, fps, bitrate: 7.8 }
    const request = { ...expected, arguments: '-i arbitrary.mov' }
    assert.deepEqual(validateEncoding(request), expected)
    assert.notEqual(validateEncoding(request), request)
  }
  for (const settings of [
    { fps: 23 },
    { fps: 61 },
    { fps: 30.1 },
    { fps: '30' },
    { fps: NaN },
    { codec: 'h265' },
    { codec: 'libx264' },
    { quality: 'small' },
    ...[null, 0.99, 1.11, 200.1, NaN, Infinity, '35'].map((bitrate) => ({ bitrate })),
  ])
    assert.throws(() => validateEncoding({ ...defaultEncoding, ...settings } as Encoding))
  for (const bad of [null, [], 1, '', {}]) assert.throws(() => validateEncoding(bad as Encoding))
  for (const bad of ['720', 360, 2161, 4320, NaN]) assert.throws(() => checkQuality(bad as Quality))
  for (const size of [720, 1080, 2160] as const) checkQuality(size)
})

test('4K honors canvas orientation, square and original aspect ratios', () => {
  const p = blank()
  assert.deepEqual(frameSize(p, 2160), { width: 3840, height: 2160 })
  assert.deepEqual(frameSize({ ...p, ratio: '9:16' }, 2160), { width: 2160, height: 3840 })
  assert.deepEqual(frameSize({ ...p, ratio: '1:1' }, 2160), { width: 2160, height: 2160 })
  const a = { id: 'ultrawide', width: 2400, height: 1000 }
  assert.deepEqual(
    frameSize({ ...p, ratio: 'original', assets: [a as (typeof p.assets)[number]], sequence: [a.id] }, 2160),
    { width: 3840, height: 1600 },
  )
})

test('NTSC video ticks align with exact source time over a long timeline', () => {
  for (const [label, num] of [
    [23.976, 24000],
    [29.97, 30000],
    [59.94, 60000],
  ]) {
    const c = frameClock(label)
    assert.equal(c.rate, num + '/1001')
    assert.equal(c.timeBase, '1001/' + num)
    for (const n of [1, 5, 8001, 834927]) {
      const time = (n * 1001) / num
      assert.equal(c.frame(time), n)
      assert.equal(c.first(time), n)
      assert.equal(c.first(time + 0.000001), n + 1)
      assert.equal(c.ticks(time), n * 1001000)
    }
  }
})

test('mixed still, video and transitions render exact HEVC tracks while proofs stay at 30 fps', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-encoding-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const still = join(dir, 'still.png'),
    video = join(dir, 'source.mp4'),
    dest = join(dir, 'output.mp4')
  const create = (...args: string[]) =>
    execFileSync(binary('ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', ...args])
  create('color=blue:s=160x90', '-frames:v', '1', still)
  create('testsrc2=s=160x90:r=25:d=1', '-c:v', 'libx264', video)
  const a = await probe(still),
    b = await probe(video)
  const p = blank()
  p.assets = [a, b]
  p.sequence = [a.id, b.id, a.id, b.id]
  p.ranges = p.sequence.map(() => ({ in: 0, out: 0.9 }))
  p.operations = [
    {
      id: 'trans',
      kind: 'effect',
      effect: 'transition',
      start: 0,
      end: 3.6,
      status: 'applied',
      params: { style: 'fade', duration: 0.23 },
    },
  ]
  const timeline = checkProject(p)
  assert.equal(timeline.transitions?.length, 3)
  const encoding: Encoding = { fps: 23.976, quality: 'high', codec: 'hevc' }
  for (const preview of [undefined, { scale: 1 }]) {
    await render(p, timeline, dest, { width: 160, height: 90 }, {}, () => {}, AbortSignal.timeout(30000), {
      encoding,
      preview,
    })
    const info = JSON.parse(
      execFileSync(binary('ffprobe'), ['-v', 'error', '-show_streams', '-of', 'json', dest], {
        encoding: 'utf8',
      }),
    )
    const [v, sound] = info.streams
    assert.equal(v.codec_name, preview ? 'h264' : 'hevc')
    assert.equal(v.codec_tag_string, preview ? 'avc1' : 'hvc1')
    assert.equal(v.avg_frame_rate, preview ? '30/1' : '24000/1001')
    assert.equal(+v.nb_frames, Math.round(timeline.duration * (preview ? 30 : 24000 / 1001)))
    assert.equal(sound.codec_name, 'aac')
    assert.ok(Math.abs(+sound.duration - timeline.duration) < 0.025)
  }
})

test('quality presets and target Mbps are mutually exclusive, with a two second keyframe interval', () => {
  const clock = frameClock(59.94)
  for (const codec of ['h264', 'hevc'] as const) {
    const values = []
    for (const quality of ['high', 'standard', 'compact'] as const) {
      const encode = (bitrate?: number) => videoArgs({ codec, quality, bitrate, fps: 59.94 }, clock, false)
      const args = encode()
      assert.ok(args.includes('-crf') && !args.includes('-b:v'))
      values.push(Number(args[args.indexOf('-crf') + 1]))
      assert.equal(args[args.indexOf('-g') + 1], '120')
      assert.equal(args[args.indexOf('-r') + 1], '60000/1001')
      const target = encode(15.7)
      assert.ok(!target.includes('-crf') && target.includes('-b:v'))
      assert.equal(target[target.indexOf('-b:v') + 1], '15700k')
    }
    assert.deepEqual(values, codec === 'h264' ? [18, 23, 28] : [22, 27, 32])
  }
})

test('high-rate proxies keep the timeline duration when unused frames are discarded before scaling', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-high-rate-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const src = join(dir, '60fps.mp4')
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=2160x1216:r=60:d=0.5',
    '-c:v',
    'libx264',
    '-threads:v',
    '2',
    '-preset',
    'ultrafast',
    src,
  ])
  const source = await probe(src)
  const { path } = await prepare(source, dir)
  assert.notEqual(path, src)
  const proxy = await probe(path)
  assert.equal(source.fps, 60)
  assert.equal(proxy.fps, 30)
  assert.equal(proxy.duration, source.duration)
  assert.ok(proxy.width <= 1280 && proxy.height <= 720)
})
