import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { defaultChannel, mixGain, type Mixer } from '../src/core/mixer'
import { proofPlan } from '../src/core/proof'
import type { Project } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'
import { mixEnvelope } from '../src/desktop/media/mixEnvelope'
import { movieSources } from '../src/desktop/media/renderInputs'
import { createRenderGraph } from '../src/desktop/media/renderGraph'
import { resolveOutput } from '../src/desktop/media/output'
import { appendMainTrack } from '../src/desktop/media/mainTrack'
import { appendMusic } from '../src/desktop/media/audioGraph'

const hz = 48000
const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
const left = (pcm: Buffer, at: number) => pcm.readInt16LE(Math.round(at * hz) * 4)
function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) <= 2, 'sample ' + actual + ' expected ' + expected)
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-mixer-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'shot.mov')
  const take = join(dir, 'take.wav')
  const loop = join(dir, 'loop.wav')
  // Stereo plateaus expose sample-accurate linear gains and channel swaps.
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=96x54:r=30:d=3',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.25|-0.125:s=48000:d=3',
    '-c:v',
    'libx264',
    '-c:a',
    'pcm_s24le',
    source,
  )
  ff('-f', 'lavfi', '-i', "aevalsrc='if(lt(t,0.5),0,0.125)|if(lt(t,0.5),0,0.125)':s=48000:d=3", take)
  ff('-f', 'lavfi', '-i', 'aevalsrc=-0.0625|0.25:s=48000:d=0.25', loop)
  const assets = await Promise.all([source, take, loop].map((path) => probe(path)))
  const [video, recording, music] = assets
  const p: Project = {
    ...blank(),
    assets,
    sequence: [video.id],
    operations: [
      { kind: 'volume', id: 'level', start: 0, end: 3, status: 'applied', value: 0.5 },
      { kind: 'split', id: 'edit', start: 1.13, end: 1.13, status: 'applied' },
      {
        kind: 'music',
        id: 'speech',
        assetId: recording.id,
        start: 0.25,
        end: 2.75,
        status: 'applied',
        value: 0.5,
        detached: true,
        mediaOffset: 0.5,
      },
      { kind: 'music', id: 'bed', assetId: music.id, start: 0.4, end: 2.8, status: 'applied', value: 0.25 },
    ],
  }
  const pcm = async (timeline = checkProject(p), window?: { fromFrame: number; toFrame: number }) => {
    const out = join(dir, 'mixed.mp4')
    await render(p, timeline, out, { width: 96, height: 54 }, {}, () => {}, AbortSignal.timeout(15000), {
      preview: { scale: 1, intermediate: true, window },
    })
    return ff('-i', out, '-ac', '2', '-ar', '48000', '-f', 's16le', '-')
  }
  return { p, pcm, recording, dir }
}

test('per-sample gains on sound, linked dialogue and looping music keep stereo, clip volume and proof phase', async (t) => {
  const { p, pcm } = await fixture(t)
  p.mixer = {
    sound: {
      ...defaultChannel(),
      gain: 0.8,
      keys: [
        { time: 0.1, gain: 0 },
        { time: 1.72, gain: 1 },
        { time: 2.6, gain: 0.25 },
      ],
    },
    recording: {
      ...defaultChannel(),
      gain: 0.5,
      keys: [
        { time: 0.3, gain: 1 },
        { time: 1.13, gain: 0.25 },
        { time: 2.2, gain: 0.75 },
      ],
    },
    music: {
      ...defaultChannel(),
      gain: 0.6,
      keys: [
        { time: 0.4, gain: 0 },
        { time: 1.68, gain: 1 },
        { time: 2.4, gain: 0 },
      ],
    },
  }
  const output = await pcm()
  assert.equal(output.length, 3 * hz * 4)
  for (let i = 0; i < 3 * hz; i += 43) {
    const time = i / hz
    const a = mixGain(p.mixer, 'sound', time) * 0.5
    const b = time >= 0.25 && time < 2.75 ? mixGain(p.mixer, 'recording', time) * 0.5 : 0
    const c = time >= 0.4 && time < 2.8 ? mixGain(p.mixer, 'music', time) * 0.25 : 0
    close(output.readInt16LE(i * 4), 8192 * a + 4096 * b - 2048 * c)
    close(output.readInt16LE(i * 4 + 2), -4096 * a + 4096 * b + 8192 * c)
  }
  const plan = proofPlan(checkProject(p), [0.65, 2.1])
  const tile = plan.parts[0]
  const selected = await pcm(tile.timeline, tile.window)
  const expected = output.subarray(plan.fromFrame * 1600 * 4, plan.toFrame * 1600 * 4)
  assert.equal(selected.length, expected.length)
  for (let i = 0; i < selected.length; i += 2) close(selected.readInt16LE(i), expected.readInt16LE(i))
})

test('mute takes priority over multiple solos and unchanged mixes keep the original path', async (t) => {
  const { p, pcm } = await fixture(t)
  assert.equal(mixEnvelope(undefined, 'recording', 0, 1), '')
  assert.equal(mixEnvelope({ sound: defaultChannel() }, 'sound', 0, 1), '')
  const solo = { ...defaultChannel(), solo: true }
  p.mixer = { sound: solo, music: solo }
  close(left(await pcm(), 1), 4096 - 512)
  p.mixer.sound = { ...solo, muted: true }
  close(left(await pcm(), 1), -512)
  p.mixer.music = { ...solo, muted: true }
  close(left(await pcm(), 1), 0)
  p.mixer = { recording: { ...solo, gain: 0.5 } }
  close(left(await pcm(), 1), 1024)
})

test('moved recordings start on their own clock across a crossfade, neither doubled nor treated as music', async (t) => {
  const { p, pcm, recording } = await fixture(t)
  p.mixer = {
    recording: {
      ...defaultChannel(),
      solo: true,
      gain: 0.5,
      keys: [
        { time: 0.8, gain: 0 },
        { time: 1.8, gain: 1 },
      ],
    },
  }
  p.operations = [
    { kind: 'split', id: 'cut', status: 'applied', start: 1.5, end: 1.5 },
    {
      kind: 'effect',
      effect: 'transition',
      id: 'fade',
      status: 'applied',
      start: 0,
      end: 3,
      params: { style: 'fade', duration: 0.5 },
    },
    {
      kind: 'music',
      id: 'take',
      status: 'applied',
      start: 0.1,
      end: 1.1,
      assetId: recording.id,
      detached: true,
      mediaOffset: 0.5,
      audioShift: 0.7,
      value: 0.5,
    },
  ]
  const timeline = checkProject(p)
  assert.ok(timeline.music[0].floating)
  const decoded = await pcm(timeline)
  for (const time of [0.5, 0.799, 0.9, 1, 1.25, 1.499, 1.6, 1.799, 1.8, 2.2])
    close(left(decoded, time), time >= 0.8 && time < 1.8 ? 1024 * (time - 0.8) : 0)
})

test('floating audio trims before tempo, pads a short take at EOF and never loops', async (t) => {
  const { p, pcm, recording } = await fixture(t)
  p.mixer = { recording: { ...defaultChannel(), solo: true } }
  const timeline = checkProject(p)
  timeline.music = [
    {
      id: 'fast',
      assetId: recording.id,
      start: 0.2,
      end: 1.2,
      mediaOffset: 0.1,
      volume: 1,
      speed: 2,
      detached: true,
      floating: true,
    },
    {
      id: 'eof',
      assetId: recording.id,
      start: 1.5,
      end: 2.9,
      mediaOffset: 2.75,
      volume: 0.5,
      detached: true,
      floating: true,
    },
  ]
  const decoded = await pcm(timeline)
  for (const time of [0.1, 0.25, 0.31, 1.3, 1.9, 2.4, 2.85]) close(left(decoded, time), 0)
  assert.ok(Math.abs(left(decoded, 0.72) - 4096) < 30)
  close(left(decoded, 1.55), 2048)
})

test('maximum key count interpolates across adjacent samples without block-size steps', async (t) => {
  const { p, pcm } = await fixture(t)
  const mixer: Mixer = {
    sound: {
      ...defaultChannel(),
      solo: true,
      keys: Array.from({ length: 64 }, (_, i) => ({ time: 0.1 + i / 48000, gain: i % 2 })),
    },
  }
  p.mixer = mixer
  const decoded = await pcm()
  for (let i = 0; i < 64; i++) close(decoded.readInt16LE((4800 + i) * 4), 4096 * (i % 2))
  close(left(decoded, 2), 4096)
})

test('mute, solo and zero levels exclude audio-only sources from preflight and FFmpeg, never the picture', async (t) => {
  const { p, pcm } = await fixture(t)
  const [video, voice, bed] = p.assets
  const solo = { ...defaultChannel(), solo: true }
  const cases: [Mixer, string[]][] = [
    [{ sound: solo }, [video.id]],
    [{ recording: solo }, [video.id, voice.id]],
    [{ music: solo }, [video.id, bed.id]],
    [{ recording: solo, music: solo }, [video.id, voice.id, bed.id]],
    [
      { recording: { ...defaultChannel(), muted: true }, music: { ...defaultChannel(), gain: 0 } },
      [video.id],
    ],
    [
      {
        music: {
          ...defaultChannel(),
          keys: [
            { time: 0, gain: 0 },
            { time: 1, gain: 0.75 },
          ],
        },
      },
      [video.id, voice.id, bed.id],
    ],
  ]
  for (const [mixer, expected] of cases) {
    p.mixer = mixer
    const timeline = checkProject(p)
    assert.deepEqual(
      movieSources(p.assets, timeline, 30).map((a) => a.id),
      expected,
    )
    const graph = createRenderGraph(
      p.assets,
      timeline,
      resolveOutput(timeline, { width: 96, height: 54 }, {}),
    )
    await appendMainTrack(graph, async () => 0)
    appendMusic(graph)
    assert.deepEqual(
      p.assets.filter((a) => graph.inputs.includes(a.path)).map((a) => a.id),
      expected,
    )
  }
  voice.offline = true
  bed.offline = true
  p.mixer = { sound: solo }
  close(left(await pcm(), 0.75), 4096)
  p.mixer = { music: solo }
  assert.throws(() => movieSources(p.assets, checkProject(p), 30), /loop.wav$/)
  video.offline = true
  p.mixer = { sound: { ...defaultChannel(), muted: true } }
  assert.throws(() => movieSources(p.assets, checkProject(p), 30), /shot.mov.*take.wav.*loop.wav/)
})

test('the selected AAC export keeps the moved voice and its preview fade at the same samples', async (t) => {
  const { p, pcm, dir } = await fixture(t)
  const voice = join(dir, 'voice.wav')
  ff('-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=2.5', voice)
  const take = await probe(voice)
  p.assets.push(take)
  p.operations = [
    {
      kind: 'music',
      id: 'voice',
      status: 'applied',
      assetId: take.id,
      start: 0,
      end: 2.5,
      detached: true,
      audioShift: 0.25,
    },
  ]
  p.mixer = {
    recording: {
      ...defaultChannel(),
      solo: true,
      gain: 0.9,
      keys: [
        { time: 0.25, gain: 0 },
        { time: 1.25, gain: 1 },
        { time: 2.75, gain: 0 },
      ],
    },
  }
  const preview = await pcm()
  const out = join(dir, 'selected.mp4')
  await render(p, checkProject(p), out, { width: 96, height: 54 }, {}, () => {}, AbortSignal.timeout(15000), {
    selection: [0.5, 2.5],
  })
  const actual = ff('-i', out, '-ac', '2', '-ar', '48000', '-f', 's16le', '-')
  let error = 0,
    power = 0
  for (let i = 1024; i < 2 * hz - 1024; i++) {
    const expected = preview.readInt16LE((i + hz / 2) * 4)
    error += (expected - actual.readInt16LE(i * 4)) ** 2
    power += expected ** 2
  }
  assert.ok(power > 0 && error / power < 0.025, 'audio error ' + error / power)
})
