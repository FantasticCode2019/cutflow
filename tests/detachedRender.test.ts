import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { channel } from 'node:diagnostics_channel'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { detachAudio } from '../src/core/detach'
import { defaults } from '../src/core/effects'
import { proofPlan } from '../src/core/proof'
import { moveClip } from '../src/core/rearrange'
import type { Operation, Project, Timeline } from '../src/core/types'
import { extractAudio } from '../src/desktop/detach'
import { binary, probe, render } from '../src/desktop/media'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 分离音轨-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'clip.mp4')
  const recording = join(dir, 'recording.flac')
  ff('-f', 'lavfi', '-i', 'color=black:s=160x90:r=30:d=5', '-c:v', 'libx264', source)
  // Four half-second blocks: low tone, deleted tone, silence, high tone.
  ff(
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0.2*sin(2*PI*t*if(lt(t,0.5),440,if(lt(t,1),960,if(lt(t,1.5),0,880))))':s=44100:d=2",
    '-c:a',
    'flac',
    recording,
  )
  const video = await probe(source)
  const audio = await probe(recording)
  const p: Project = { ...blank(), assets: [video, audio], sequence: [video.id] }
  return { p, audio, out: join(dir, 'out.mp4') }
}

async function exportAudio(p: Project, timeline: Timeline, out: string) {
  // Observe the actual FFmpeg invocation without replacing the decoder.
  const trace = channel('tracing:child_process.spawn:start')
  let args: string[] = []
  const observe = (message: unknown) => {
    const { process } = message as { process: { spawnargs: string[] } }
    if (process.spawnargs.includes('-/filter_complex')) args = process.spawnargs
  }
  trace.subscribe(observe)
  try {
    await render(p, timeline, out, { width: 160, height: 90 }, {}, () => {}, AbortSignal.timeout(30_000))
  } finally {
    trace.unsubscribe(observe)
  }
  const pcm = ff('-i', out, '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
  // Count upward crossings with hysteresis over 100ms of decoded AAC.
  function tone(time: number, hz: number) {
    const first = Math.round(time * 8000)
    let negative = false,
      cycles = 0,
      peak = 0
    for (let i = first; i < first + 800; i++) {
      const value = pcm.readInt16LE(2 * i)
      peak = Math.max(peak, Math.abs(value))
      if (value < -200) negative = true
      if (value > 200 && negative) {
        negative = false
        cycles++
      }
    }
    if (!hz) assert.ok(peak < 10, `expected silence at ${time}s, peak was ${peak}`)
    else assert.ok(Math.abs(cycles * 10 - hz) <= 10, `expected ${hz}Hz at ${time}s, found ${cycles * 10}Hz`)
  }
  return { args, tone }
}

test('a cut drops the deleted sound and reuses one input for the retained pieces', async (t) => {
  const { p, audio, out } = await fixture(t)
  p.ranges = [{ in: 0, out: 2 }]
  p.operations = [
    {
      id: 'recording',
      kind: 'music',
      status: 'applied',
      assetId: audio.id,
      start: 0,
      end: 2,
      detached: true,
    },
    { id: 'cut', kind: 'cut', status: 'applied', start: 0.5, end: 1 },
  ]
  const { args, tone } = await exportAudio(p, checkProject(p), out)
  assert.equal(args.filter((a) => a === audio.path).length, 1)
  assert.ok(!args.includes('-stream_loop'))
  tone(0.2, 440)
  tone(0.6, 0)
  tone(1.2, 880)
})

test('extreme tempos keep deleted samples out of slowed silence and respect the next source attack', async (t) => {
  const { p, audio, out } = await fixture(t)
  p.ranges = [{ in: 0, out: 2 }]
  p.operations = [
    { id: 'take', kind: 'music', assetId: audio.id, detached: true, start: 0, end: 2, status: 'applied' },
    { id: 'fast', kind: 'speed', value: 4, start: 0, end: 0.5, status: 'applied' },
    { id: 'gap', kind: 'cut', start: 0.5, end: 1, status: 'applied' },
    { id: 'slow', kind: 'speed', value: 0.25, start: 1, end: 1.5, status: 'applied' },
  ]
  const { tone } = await exportAudio(p, checkProject(p), out)
  tone(0.005, 440)
  tone(0.3, 0)
  tone(1.9, 0)
  tone(2.2, 880)
})

test('reordered and repeated recording sections end at EOF while ordinary music still loops', async (t) => {
  const { p, audio, out } = await fixture(t)
  const alias = { ...audio, id: 'alias' }
  p.assets.push(alias)
  const timeline = checkProject(p)
  const take = { id: 'recording', assetId: audio.id, volume: 1, detached: true }
  timeline.music = [
    { ...take, assetId: alias.id, start: 0.8, end: 1.3, mediaOffset: 0 },
    { ...take, start: 0, end: 0.5, mediaOffset: 1.5 },
    // A recording ending early must leave silence instead of replaying its head.
    { ...take, start: 1.3, end: 1.8, mediaOffset: 1.75 },
    { id: 'music', assetId: audio.id, start: 2, end: 5, volume: 0.5 },
  ]
  const { args, tone } = await exportAudio(p, timeline, out)
  assert.equal(args.filter((a) => a === audio.path).length, 2)
  assert.equal(args.filter((a) => a === '-stream_loop').length, 1)
  tone(0.1, 880)
  tone(0.6, 0)
  tone(1, 440)
  tone(1.35, 880)
  tone(1.6, 0)
  tone(2.2, 440)
  tone(2.7, 960)
  tone(3.2, 0)
  tone(3.7, 880)
  tone(4.2, 440)
})

test('detaching either side keeps original samples, tempo, gain and crossfades through renders and proof windows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 变速与交叠-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const signal = AbortSignal.timeout(30_000)
  const source = join(dir, 'primary.mov')
  const out = join(dir, 'proof.mp4')
  // A conspicuously different tone occupies the deleted source interval.
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=160x90:r=30:d=4',
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0.2*sin(2*PI*t*if(lt(t,2),440,if(lt(t,2.5),1500,880)))':s=48000:d=4",
    '-c:v',
    'libx264',
    '-c:a',
    'pcm_s24le',
    source,
  )
  const video = await probe(source)
  const recording = await probe(await extractAudio(video, dir, signal))
  const original: Project = { ...blank(), assets: [video, recording], sequence: [video.id] }
  const changes: Operation[] = [
    { id: 'cut', kind: 'cut', start: 2, end: 2.5, status: 'applied' },
    { id: 'fast', kind: 'speed', start: 1, end: 1.8, value: 2, status: 'applied' },
    { id: 'slow', kind: 'speed', start: 2.5, end: 4, value: 0.5, status: 'applied' },
    {
      id: 'blend',
      kind: 'effect',
      effect: 'transition',
      params: { style: 'fade', duration: 0.5 },
      start: 0,
      end: 4,
      status: 'applied',
    },
    { id: 'gain', kind: 'volume', value: 0.6, start: 0, end: 4, status: 'applied' },
  ]
  const p = { ...original, operations: changes }
  const timeline = checkProject(p)
  assert.ok(timeline.clips[3].start < timeline.clips[2].start)
  const renderPcm = async (
    project: Project,
    t = checkProject(project),
    window?: { fromFrame: number; toFrame: number },
  ) => {
    await render(project, t, out, { width: 160, height: 90 }, {}, () => {}, signal, {
      preview: { scale: 1, intermediate: true, window },
    })
    return ff('-i', out, '-ac', '1', '-ar', '48000', '-f', 's16le', '-')
  }
  const reference = await renderPcm(p)
  assert.equal(reference.length, Math.round(4.1 * 48000) * 2)
  for (const indexes of [[0, 1, 2], [3], [0, 1, 2, 3]]) {
    const ops = indexes.flatMap((i) => detachAudio(p, timeline, timeline.clips[i], recording))
    const after = await renderPcm({ ...p, operations: [...changes, ...ops] })
    assert.ok(after.equals(reference), 'separated shots ' + indexes.join(','))
  }

  // Separate first, then edit the recording's gain, retime, delete and join.
  const uncut = checkProject(original)
  const ops = detachAudio(original, uncut, uncut.clips[0], recording)
  ops[1].value = 0.6
  const detached = { ...original, operations: [...ops, ...changes.filter((o) => o.kind !== 'volume')] }
  assert.ok((await renderPcm(detached)).equals(reference))
  const { tone } = await exportAudio(detached, checkProject(detached), join(dir, 'movie.mp4'))
  tone(0.2, 440)
  tone(1.8, 880)
  tone(3.9, 880)
  const proof = proofPlan(checkProject(detached), [0.45, 1.65])
  assert.equal(proof.parts.length, 1)
  const [part] = proof.parts
  const slice = await renderPcm(detached, part.timeline, part.window)
  assert.ok(slice.equals(reference.subarray(proof.fromFrame * 3200, proof.toFrame * 3200)))
  const reordered = moveClip(detached, 3, 0)!.project
  const refMoved = moveClip(p, 3, 0)!.project
  assert.ok((await renderPcm(reordered)).equals(await renderPcm(refMoved)))

  // Detached dialogue still gets the main effects and drives music ducking.
  // The short independent backing track continues to loop on the output clock.
  const bed = join(dir, 'bed.flac')
  ff('-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=0.6', bed)
  const music = await probe(bed)
  const mix = (edit: Project): Project => ({
    ...edit,
    assets: [...edit.assets, music],
    operations: [
      ...edit.operations,
      { id: 'bed', kind: 'music', start: 0, end: 4, assetId: music.id, status: 'applied', value: 0.5 },
      { id: 'eq', kind: 'effect', effect: 'eq', params: defaults('eq'), start: 0, end: 4, status: 'applied' },
      {
        id: 'duck',
        kind: 'effect',
        effect: 'duck',
        params: defaults('duck'),
        start: 0,
        end: 4,
        status: 'applied',
      },
    ],
  })
  const mixed = await renderPcm(mix(detached))
  assert.ok(!mixed.equals(reference))
  assert.ok(mixed.equals(await renderPcm(mix(p))))
  const duckOnly = (edit: Project) => {
    const withBed = mix(edit)
    return { ...withBed, operations: withBed.operations.filter((o) => o.effect !== 'eq') }
  }
  assert.ok((await renderPcm(duckOnly(detached))).equals(await renderPcm(duckOnly(p))))

  // A timed EQ starts and stops inside decoder packets of different sizes.
  const localEQ = (edit: Project): Project => ({
    ...edit,
    operations: [
      ...edit.operations,
      {
        id: 'eq',
        kind: 'effect',
        effect: 'eq',
        params: { ...defaults('eq'), mid: 12 },
        start: 0.317,
        end: 1.173,
        status: 'applied',
      },
    ],
  })
  const processed = await renderPcm(localEQ(p))
  assert.ok(!processed.equals(reference))
  assert.ok(processed.equals(await renderPcm(localEQ(detached))))
})
