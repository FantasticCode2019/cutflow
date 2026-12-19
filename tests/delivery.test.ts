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
