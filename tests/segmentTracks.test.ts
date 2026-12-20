import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { defaults } from '../src/core/effects'
import { defaultEncoding } from '../src/core/encoding'
import { binary, probe, render } from '../src/desktop/media'
import { resolveOutput, type RenderOptions } from '../src/desktop/media/output'

const size = { width: 160, height: 90 }
const encoding = { ...defaultEncoding, fps: 29.97 }
const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args], { maxBuffer: 8 * 1024 * 1024 })
const streams = (path: string) =>
  JSON.parse(
    execFileSync(binary('ffprobe'), ['-v', 'error', '-of', 'json', '-show_streams', path], {
      encoding: 'utf8',
    }),
  ).streams

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-tracks-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'shot.mov')
  const music = join(dir, 'bed.wav')
  ff(
    '-f',
    'lavfi',
    '-i',
    "color=red:s=160x90:r=30:d=4,drawbox=color=blue:t=fill:enable='gte(t,2)'",
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:r=44100:d=4',
    '-c:v',
    'libx264',
    '-c:a',
    'pcm_s16le',
    source,
  )
  ff('-f', 'lavfi', '-i', 'sine=f=880:r=48000:d=0.55', music)
  const p = blank()
  const [clip, bed] = await Promise.all([probe(source), probe(music)])
  p.assets = [clip, bed]
  p.sequence = [clip.id]
  p.operations = [
    { id: 'split', kind: 'split', status: 'applied', start: 2, end: 2 },
    {
      id: 'fade',
      kind: 'effect',
      effect: 'transition',
      status: 'applied',
      start: 0,
      end: 4,
      params: { style: 'fade', duration: 0.4 },
    },
    { id: 'music', kind: 'music', status: 'applied', assetId: bed.id, start: 0, end: 4, value: 0.5 },
    {
      id: 'duck',
      kind: 'effect',
      effect: 'duck',
      status: 'applied',
      start: 0,
      end: 4,
      params: defaults('duck'),
    },
    {
      id: 'voice',
      kind: 'effect',
      effect: 'voice',
      status: 'applied',
      start: 0.5,
      end: 2.6,
      params: defaults('voice'),
    },
  ]
  const timeline = checkProject(p)
  async function encode(name: string, options: RenderOptions) {
    const path = join(dir, name + (options.track === 'audio' ? '.m4a' : '.mp4'))
    const engine = await render(p, timeline, path, size, {}, () => {}, AbortSignal.timeout(30_000), {
      encoding,
      lufs: -14,
      ...options,
    })
    assert.equal(engine, 'software')
    return path
  }
  return { timeline, encode, music, clip }
}

test('a single AAC pass keeps the original 48 kHz mix and ducking across transitions and fractional selections', async (t) => {
  const { timeline, encode } = await fixture(t)
  for (const selection of [undefined, [0.245, 3.172] as [number, number]]) {
    const whole = await encode('normal', { selection })
    // A missing title bitmap would fail immediately if the audio pass built
    // any video manifests. A changed cue must have no effect on the mix.
    timeline.captions.push({ id: 'not-painted', start: 0.1, end: 1, text: 'skip' })
    const sound = await encode('sound', { track: 'audio', selection })
    timeline.captions.pop()
    const tracks = streams(sound)
    assert.equal(tracks.length, 1)
    const output = resolveOutput(timeline, size, { encoding, selection })
    const samples = output.audioWindow
      ? output.audioWindow.after - output.audioWindow.first
      : Math.round(timeline.duration * 48_000)
    assert.equal(tracks[0].duration_ts, samples)
    const pcm = (file: string) => ff('-i', file, '-map', '0:a', '-f', 's16le', '-')
    assert.ok(pcm(sound).equals(pcm(whole)))
  }
})

test('isolated H.264 and HEVC pieces start at zero, have no B frames, and keep the exact transition clock', async (t) => {
  const { timeline, encode, music } = await fixture(t)
  const reference = await encode('reference', {})
  await unlink(music)
  const pixels = (file: string) => ff('-i', file, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  const full = pixels(reference)
  for (const codec of ['h264', 'hevc'] as const) {
    const window = { fromFrame: 43, toFrame: 64 }
    const part = await encode(codec, { track: 'video', window, encoding: { ...encoding, codec } })
    const tracks = streams(part)
    assert.equal(tracks.length, 1)
    assert.equal(tracks[0].codec_name, codec)
    assert.equal(tracks[0].start_pts, 0)
    assert.equal(tracks[0].has_b_frames, 0)
    assert.equal(tracks[0].duration_ts, 21 * 1001)
    const cut = pixels(part)
    const frameBytes = 3 * size.width * size.height
    assert.equal(cut.length, 21 * frameBytes)
    for (let n = 0; n < 21; n++)
      for (const channel of [0, 1, 2])
        assert.ok(
          Math.abs(cut[n * frameBytes + channel] - full[(43 + n) * frameBytes + channel]) < 10,
          'transition frame ' + n,
        )
  }
  const last = resolveOutput(timeline, size, { encoding }).expectedFrames
  const tail = await encode('tail', { track: 'video', window: { fromFrame: last - 1, toFrame: last } })
  assert.equal(streams(tail)[0].duration_ts, 1001)
})

test('soundless clips contribute exact silence without opening a picture decoder', async (t) => {
  const { timeline, encode, clip } = await fixture(t)
  timeline.music = []
  timeline.effects = []
  clip.hasAudio = false
  await unlink(clip.path)
  const sound = await encode('silent', { track: 'audio', lufs: undefined })
  const pcm = ff('-i', sound, '-f', 's16le', '-')
  assert.ok(pcm.length >= timeline.duration * 48_000 * 4)
  assert.ok(pcm.every((sample) => sample === 0))
})
