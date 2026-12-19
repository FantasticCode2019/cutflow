import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { batchProjects } from '../src/core/delivery'
import { blank, checkProject, editSnapshot, serialize } from '../src/core/document'
import { effectDraft } from '../src/core/effects'
import { priorSteps, remapAssetIds, restoreSteps } from '../src/core/history'
import { fromRecipe, toRecipe } from '../src/core/interchange'
import type { Asset, Project } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'
import { packageProject } from '../src/desktop/portable'
import { projectText } from '../src/desktop/projectStore'

const asset: Asset = {
  id: 'video',
  duration: 10,
  kind: 'video',
  width: 160,
  height: 90,
  fps: 30,
  name: 'original',
  path: 'original.mp4',
  hasAudio: true,
  url: '',
}
const full: Project = { ...blank(), assets: [asset], sequence: [asset.id] }
const trimmed: Project = {
  ...full,
  sequence: [asset.id, asset.id],
  ranges: [
    { in: 7, out: 9 },
    { in: 1, out: 2 },
  ],
}

test('named edits have independent media ranges and only documents using the new fields require v2', () => {
  const original = { id: 'one', name: '原片', ...editSnapshot(full) }
  const partial = { id: 'two', name: '局部', ...editSnapshot(trimmed) }
  const versions = [original, partial]
  const current = { ...trimmed, versions }
  const restored = { ...current, ...editSnapshot(original) }
  assert.equal(checkProject(current).sourceDuration, 3)
  assert.equal(checkProject(restored).sourceDuration, 10)
  assert.equal(checkProject({ ...restored, ...editSnapshot(partial) }).sourceDuration, 3)
  assert.throws(() => checkProject({ ...full, versions: [{ ...partial, ranges: [] }] }), /数量/)
  assert.equal(JSON.parse(serialize({ ...full, versions: [original] })).version, 1)
  for (const p of [current, restored, trimmed]) {
    assert.equal(JSON.parse(serialize(p)).version, 2)
    assert.equal(p.version, 1)
  }
  const overlay: Project = {
    ...full,
    operations: [
      { id: 'b', kind: 'overlay', assetId: asset.id, start: 0, end: 2, mediaOffset: 4, status: 'applied' },
    ],
  }
  assert.equal(JSON.parse(serialize(overlay)).version, 2)
})

test('undo-only ranges trigger v2 and survive the asset ID change on reopening', () => {
  const later = { ...full, revision: 1 }
  const history = priorSteps([
    { project: trimmed, action: '修剪' },
    { project: later, action: '恢复' },
  ])
  const doc = JSON.parse(projectText(later, history))
  assert.equal(doc.version, 2)
  assert.equal(doc.ranges, undefined)
  assert.equal(doc.undo[0].edit.version, 1)
  const fresh = { ...later, assets: [{ ...asset, id: 'new' }], sequence: ['new'] }
  const ids = new Map([[asset.id, 'new']])
  const [step] = restoreSteps(doc.undo, fresh, ids)
  assert.deepEqual(step.project.sequence, ['new', 'new'])
  assert.deepEqual(step.project.ranges, trimmed.ranges)
  assert.equal(checkProject(step.project).duration, 3)
  doc.undo[0].edit.ranges.pop()
  assert.deepEqual(restoreSteps(doc.undo, fresh, ids), [])
  assert.equal(JSON.parse(projectText(later)).version, 1)
})

test('library batch recognizes whole-sequence processing but applies it to each complete asset', () => {
  const p = {
    ...trimmed,
    assets: [asset, { ...asset, id: 'other', duration: 4 }],
    operations: [effectDraft('color', trimmed, 0, 3), effectDraft('denoise', trimmed, 0, 2)],
  }
  const jobs = batchProjects(p)
  assert.deepEqual(
    jobs.map((job) => checkProject(job).duration),
    [10, 4],
  )
  for (const job of jobs) {
    assert.equal(job.ranges, undefined)
    assert.deepEqual(
      job.operations.map((o) => [o.effect, o.start, o.end]),
      [['color', 0, job.assets[0].duration]],
    )
  }
})

test('packaged cuts round-trip through external JSON and render in the requested media order', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-ranges-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
  const signal = AbortSignal.timeout(30_000)
  const source = join(dir, 'levels.mp4')
  ff(
    '-f',
    'lavfi',
    '-i',
    "nullsrc=s=160x90:r=30:d=3,geq=lum='16+100*floor(T)':cb=128:cr=128",
    '-c:v',
    'libx264',
    source,
  )
  const a = await probe(source)
  const p: Project = {
    ...blank(),
    assets: [a],
    sequence: [a.id, a.id, a.id],
    ranges: [
      { in: 2.25, out: 2.75 },
      { in: 0.25, out: 0.75 },
      { in: 1.25, out: 1.75 },
    ],
  }
  const path = await packageProject(p, dir, () => {}, signal)
  const doc = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(doc.version, 2)
  const loaded = await probe(join(dirname(path), doc.assets[0].path))
  const reopened: Project = { ...doc, version: 1, assets: [loaded] }
  remapAssetIds(reopened, new Map([[a.id, loaded.id]]))
  const recipe = toRecipe(reopened)
  const imported = fromRecipe(recipe, [loaded, loaded, loaded], '重排')
  assert.deepEqual(imported.ranges, p.ranges)
  const output = join(dir, 'result.mp4')
  await render(imported, checkProject(imported), output, { width: 160, height: 90 }, {}, () => {}, signal)
  const pixels = ff('-i', output, '-vf', 'scale=2:2,format=gray', '-f', 'rawvideo', '-')
  assert.equal(pixels.length, 45 * 4)
  assert.ok(pixels.subarray(0, 15 * 4).every((v) => v > 220))
  assert.ok(pixels.subarray(15 * 4, 30 * 4).every((v) => v < 10))
  assert.ok(pixels.subarray(30 * 4).every((v) => v > 100 && v < 130))
})
