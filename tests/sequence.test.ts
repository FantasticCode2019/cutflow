import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from '../src/core/document'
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
