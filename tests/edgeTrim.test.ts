import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from '../src/core/document'
import { edgeTrim, frame } from '../src/core/edgeTrim'
import { compile, toSource, validateOutputCuts } from '../src/core/timeline'
import type { Asset, Project, Operation } from '../src/core/types'

const asset: Asset = {
  id: 'video',
  kind: 'video',
  duration: 4,
  width: 320,
  height: 240,
  name: 'recording',
  path: 'recording',
  url: '',
  fps: 30,
  hasAudio: true,
}
const project: Project = {
  ...blank(),
  assets: [asset],
  sequence: [asset.id, asset.id],
  operations: [
    { id: 'speed', kind: 'speed', status: 'applied', start: 4, end: 8, value: 2 },
    { id: 'sub', kind: 'caption', status: 'applied', start: 6, end: 7, text: '示范' },
  ],
}
const t = compile(project)
test('edge trims remove exactly one range on the output clock and remain undoable', () => {
  const left = edgeTrim(t, t.clips[1], 'start', 4.5, 20)
  const right = edgeTrim(t, t.clips[0], 'end', 3.75, -10)
  assert.deepEqual(left, [4, 4.5])
  assert.deepEqual(right, [3.75, 4])
  for (const range of [left, right]) {
    assert.ok(Array.isArray(range))
    const [start, end] = range
    const op: Operation = {
      kind: 'cut',
      status: 'applied',
      id: 'trim',
      start: toSource(t, start),
      end: toSource(t, end, 'left'),
    }
    validateOutputCuts(project, t, [{ start, end, op }])
    const next = compile({ ...project, operations: [...project.operations, op] })
    assert.equal(next.duration, t.duration - (end - start))
    assert.equal(next.captions[0].start, t.captions[0].start - (end - start))
    assert.equal(next.clips[1].in, range === left ? 1 : 0)
    assert.equal(next.clips[0].out, range === right ? 3.75 : 4)
    assert.deepEqual(compile(project), t)
  }
})

test('misclicks, outward drags, crossing neighbours and losing the final frame never commit', () => {
  const c = t.clips[1]
  for (const result of [
    edgeTrim(t, c, 'start', 4.3, 3),
    edgeTrim(t, c, 'start', 4.3, -10),
    edgeTrim(t, c, 'end', 5, 10),
    edgeTrim(t, c, 'end', 5, -3),
    edgeTrim(t, c, 'start', 7, 32),
    edgeTrim(t, c, 'end', 3.9, -40),
    edgeTrim(t, c, 'start', 4.01, 10),
    edgeTrim(t, c, 'end', 4.01, -80),
    edgeTrim(t, c, 'start', 6, 80),
    edgeTrim(t, c, 'end', NaN, -10),
  ])
    assert.equal(typeof result, 'string')
  assert.deepEqual(edgeTrim(t, c, 'start', 6 - frame, 80), [4, 6 - frame])
})

test('trim gestures stop at an overlapping edge while the opposite edge can still be trimmed', () => {
  const tr: Operation = {
    id: 'tr',
    kind: 'effect',
    effect: 'transition',
    params: { style: 'fade', duration: 0.4 },
    start: 0,
    end: 8,
    status: 'applied',
  }
  const cut = compile({ ...project, operations: [...project.operations, tr] })
  const [a, b] = cut.clips
  assert.match(String(edgeTrim(cut, a, 'end', 3.5, -25)), /转场/)
  assert.match(String(edgeTrim(cut, b, 'start', 4.1, 25)), /转场/)
  assert.deepEqual(edgeTrim(cut, a, 'start', 0.5, 25), [0, 0.5])
  assert.deepEqual(edgeTrim(cut, b, 'end', 5.1, -25), [5.1, 5.6])
})
