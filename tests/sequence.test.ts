import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { compile, toSource } from '../src/core/timeline'
import { sourceSpans, appendMedia } from '../src/core/sequence'
import type { Asset, Project } from '../src/core/types'
const asset: Asset = {
  id: 'a',
  path: 'a.mp4',
  name: 'a',
  kind: 'video',
  duration: 10,
  width: 160,
  height: 90,
  fps: 30,
  hasAudio: true,
  url: '',
}
const p: Project = {
  ...blank(),
  assets: [asset],
  sequence: ['a', 'a'],
  ranges: [
    { in: 6, out: 10 },
    { in: 1, out: 5 },
  ],
}
test('partial occurrences map local file time independently of uncut sequence time', () => {
  const t = compile({ ...p, operations: [{ id: 'c', kind: 'cut', start: 3, end: 5, status: 'applied' }] })
  assert.deepEqual(
    t.clips.map((c) => [c.in, c.out]),
    [
      [6, 9],
      [2, 5],
    ],
  )
  assert.equal(t.sourceDuration, 8)
  assert.equal(toSource(t, 3), 5)
  assert.equal(compile({ ...p, ...appendMedia(p, [asset]) }).sourceDuration, 18)
  assert.equal(compile({ ...p, ranges: undefined }).sourceDuration, 20)
})
test('range cardinality, length and actual media bounds are enforced', () => {
  for (const r of [
    { in: 4, out: 4 },
    { in: -1, out: 2 },
    { in: 0, out: 11 },
    { in: 0, out: NaN },
  ]) {
    assert.throws(() => sourceSpans({ ...p, ranges: [r, r] }), /入点/)
  }
  assert.throws(() => sourceSpans({ ...p, ranges: [] }), /数量/)
})

test('batch validation reads the source ranges a bounded number of times and checks inactive edits', () => {
  let reads = 0
  const doc: Project = {
    ...p,
    get ranges() {
      reads++
      return p.ranges
    },
    operations: Array.from({ length: 1000 }, (_, i) => ({
      id: String(i),
      kind: 'caption',
      text: 'cue',
      start: 1,
      end: 2,
      status: i % 2 ? 'pending' : 'disabled',
    })),
  }
  checkProject(doc)
  assert.ok(reads < 10)
  doc.operations[998].end = 9
  assert.throws(() => checkProject(doc), /时间超出/)
})

test('layer offsets are validated and a B-roll clip ends at the remaining media duration', () => {
  const music: Asset = { ...asset, id: 'song', kind: 'audio' }
  const doc: Project = {
    ...p,
    assets: [asset, music],
    operations: [
      { id: 'b', kind: 'overlay', start: 1, end: 8, status: 'applied', mediaOffset: 8, assetId: 'a' },
      { id: 'm', kind: 'music', start: 0, end: 8, status: 'applied', mediaOffset: 3, assetId: 'song' },
    ],
  }
  const t = compile(doc)
  assert.equal(t.overlays?.[0].end, 3)
  assert.equal(t.overlays?.[0].mediaOffset, 8)
  assert.equal(t.music[0].mediaOffset, 3)
  doc.operations[0].mediaOffset = 10
  assert.throws(() => compile(doc), /入点/)
})
test('two adjacent ranges of the same original retain an explicit shot boundary', () => {
  const t = compile({
    ...p,
    ranges: [
      { in: 0, out: 2 },
      { in: 2, out: 4 },
    ],
    operations: [
      {
        id: 'transition',
        kind: 'effect',
        effect: 'transition',
        start: 0,
        end: 4,
        status: 'applied',
        params: { duration: 0.4, style: 'fade' },
      },
    ],
  })
  assert.equal(t.duration, 3.6)
  assert.equal(t.transitions?.length, 1)
})
