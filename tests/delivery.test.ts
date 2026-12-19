import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { batchProjects, delivery, templates } from '../src/core/delivery'
import { blank, checkProject } from '../src/core/document'
import { effectDraft } from '../src/core/effects'
import { frameSize } from '../src/core/bridge'
import { probe, binary, render } from '../src/desktop/media'
import { batchExport, proof } from '../src/desktop/delivery'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])

test('short loudness exports keep silence and preserve real stereo samples', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-loudness-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const signal = AbortSignal.timeout(30_000)
  for (const source of ['no-track', 'silent-track', 'left-only']) {
    const input = join(dir, source + '.mp4')
    const out = join(dir, source + '-export.mp4')
    const sound = source === 'left-only' ? 'aevalsrc=0.1*sin(440*2*PI*t)|0:s=48000:d=1' : 'anullsrc=d=1'
    const audio = source === 'no-track' ? [] : ['-f', 'lavfi', '-i', sound]
    ff('-f', 'lavfi', '-i', 'color=red:s=320x180:r=30:d=1', ...audio, '-c:v', 'libx264', '-c:a', 'aac', input)
    const a = await probe(input)
    const p = { ...blank(), assets: [a], sequence: [a.id] }
    const explicit = source === 'silent-track'
    if (explicit) p.operations.push(effectDraft('loudness', p, 0, 1))
    const { project, template } = delivery(p, explicit ? 'current' : 'shorts')
    await render(project, checkProject(project), out, frameSize(project, 360), {}, () => {}, signal, template)
    const result = await probe(out)
    assert.ok(result.hasAudio && Math.abs(result.duration - 1) < 0.04)
    const pcm = ff('-i', out, '-ac', '2', '-ar', '48000', '-f', 's16le', '-')
    assert.ok(pcm.length >= 48000 * 4)
    let left = 0,
      right = 0
    for (let i = 0; i < pcm.length; i += 4) {
      left = Math.max(left, Math.abs(pcm.readInt16LE(i)))
      right = Math.max(right, Math.abs(pcm.readInt16LE(i + 2)))
    }
    assert.equal(right, 0)
    if (source === 'left-only') assert.ok(left > 1000)
    else assert.equal(left, 0)
  }
})

test('proof applies template framing, loudness and waveforms, with isolated cache entries', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-proof-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const signal = AbortSignal.timeout(30_000)
  const file = join(dir, 'wide.mp4')
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=red:s=640x360:r=30:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=d=1',
    '-af',
    'volume=0.1',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    file,
  )
  const a = await probe(file)
  const p = { ...blank(), assets: [a], sequence: [a.id] }
  const preview = (platform: string, quality: 720 | 1080 = 720) =>
    proof(p, dir, {}, () => {}, signal, platform, quality)
  const original = await preview('current')
  const shorts = await preview('shorts')
  const audio = await preview('audiogram')
  assert.equal(await proof(p, dir, {}, () => {}, signal), original)
  assert.equal(await preview('shorts'), shorts)
  const paths = [original, shorts, audio, await preview('shorts', 1080), await preview('reels')]
  assert.equal(new Set(paths).size, paths.length)
  const meta = await probe(shorts)
  assert.deepEqual([meta.width, meta.height], [360, 640])
  const crop = (path: string, filter: string, at = '0.3') =>
    ff('-ss', at, '-i', path, '-vf', filter, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  // A letterboxed wide picture would have a black top edge in the vertical frame.
  assert.ok(crop(shorts, 'crop=2:2:180:8')[0] > 220)
  const peak = (path: string) => {
    const pcm = ff('-i', path, '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
    let value = 0
    for (let i = 0; i < pcm.length; i += 2) value = Math.max(value, Math.abs(pcm.readInt16LE(i)))
    return value
  }
  assert.ok(peak(shorts) > peak(original) * 5)
  const hasWave = (path: string) =>
    crop(path, 'crop=640:60:0:300').filter((value, i) => i % 3 === 1 && value > 25).length > 100
  assert.equal(hasWave(original), false)
  assert.equal(hasWave(audio), true)

  const white = ff(
    '-f',
    'lavfi',
    '-i',
    'color=white:s=360x640,format=rgba',
    '-frames:v',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2pipe',
    '-',
  )
  p.operations.push({ id: 'title', kind: 'caption', status: 'applied', text: 'test', start: 0.5, end: 0.9 })
  const frames = { title: 'data:image/png;base64,' + white.toString('base64') }
  const captioned = await proof(p, dir, frames, () => {}, signal, 'shorts')
  assert.ok(crop(captioned, 'crop=2:2:180:8', '0.7')[1] > 220)
  assert.equal(p.ratio, '16:9')
})

test('proof scales mosaic blocks and blur radius to the selected output dimensions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-preview-scale-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const signal = AbortSignal.timeout(30_000)
  const file = join(dir, 'stripe.mp4')
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=black:s=640x360:d=0.5,drawbox=x=320:w=320:h=360:t=fill:c=white',
    '-c:v',
    'libx264',
    file,
  )
  const a = await probe(file)
  const p = { ...blank(), assets: [a], sequence: [a.id] }
  for (const effect of ['mosaic', 'blur']) {
    const op = effectDraft(effect, p, 0, a.duration)
    Object.assign(
      op.params!,
      { width: 100, height: 100 },
      effect === 'mosaic' ? { block: 96 } : { sigma: 48 },
    )
    p.operations = [op]
    const sample = async (quality: 720 | 1080) => {
      const path = await proof(p, dir, {}, () => {}, signal, 'current', quality)
      const pixels = ff('-i', path, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
      return pixels[180 * 640 + 300]
    }
    // At x=300 the 48px block spans the white side, the 32px block ends
    // at the edge. The larger blur likewise reaches farther into the black.
    assert.ok((await sample(720)) > (await sample(1080)) + 8, effect)
  }
})

test('ten platform templates, isolated batches, cached CPU proofs and cancellation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-batch-'))
  try {
    const file = join(dir, 'demo.mp4')
    execFileSync(binary('ffmpeg'), [
      '-loglevel',
      'error',
      '-i',
      'samples/ai_talk_en.mp4',
      '-t',
      '1.5',
      '-vf',
      'scale=320:180',
      '-c:v',
      'libx264',
      file,
    ])
    const a = await probe(file),
      b = await probe(file)
    const p = { ...blank(), assets: [a, b], sequence: [a.id] }
    p.operations.push(effectDraft('color', p, 0, a.duration), effectDraft('blur', p, 0, 0.5))
    const jobs = batchProjects(p)
    assert.equal(jobs.length, 2)
    assert.deepEqual(
      jobs[0].operations.map((o) => o.effect),
      ['color'],
    )
    assert.deepEqual(jobs[1].sequence, [b.id])
    const ctrl = new AbortController()
    assert.throws(() => delivery(p, 'toString'))
    assert.equal(Object.keys(templates).length, 11)
    for (const id of Object.keys(templates).filter((k) => k !== 'current')) {
      const out = join(dir, id + '.mp4')
      const { project, template } = delivery(p, id)
      const size = frameSize(project, 360)
      await render(project, checkProject(project), out, size, {}, () => {}, ctrl.signal, template)
      const meta = await probe(out)
      assert.equal(meta.width, size.width)
      assert.equal(meta.height, size.height)
    }
    const path = await batchExport(p, dir, 720, 'shorts', () => {}, ctrl.signal)
    const files = await readdir(path)
    assert.equal(files.length, 2)
    assert.equal((await probe(join(path, files[0]))).height, 1280)
    const proofs = join(dir, 'proofs')
    const preview = await proof(p, proofs, {}, () => {}, ctrl.signal)
    const progress: number[] = []
    assert.equal(await proof(p, proofs, {}, (v) => progress.push(v), ctrl.signal), preview)
    assert.deepEqual(progress, [1])
    p.operations[1].end = 1.1
    assert.notEqual(await proof(p, proofs, {}, () => {}, ctrl.signal), preview)
    ctrl.abort()
    await assert.rejects(
      proof(p, proofs, {}, () => {}, ctrl.signal),
      /abort/i,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
