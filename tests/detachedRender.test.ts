import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { channel } from 'node:diagnostics_channel'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import type { Project, Timeline } from '../src/core/types'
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
