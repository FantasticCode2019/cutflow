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

test('short loudness exports keep silence and preserve real stereo samples', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-loudness-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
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
