import test from 'node:test'
import assert from 'node:assert/strict'
import { blank } from '../src/core/document'
import { compile } from '../src/core/timeline'
import { cutMarkers } from '../src/core/silenceMarkers'
import type { Operation, Project } from '../src/core/types'

const cut = (id: string, start: number, status: Operation['status'], batchId?: string): Operation => ({
  id,
  kind: 'cut',
  status,
  start,
  end: start + 1,
  batchId,
})
const project: Project = {
  ...blank(),
  assets: [
    {
      id: 'a',
      name: 'a',
      path: 'a.mp4',
      kind: 'video',
      url: '',
      duration: 20,
      hasAudio: true,
      width: 1280,
      height: 720,
      fps: 30,
    },
  ],
  sequence: ['a'],
  operations: [
    { id: 'fast', kind: 'speed', status: 'applied', value: 2, start: 0, end: 20 },
    cut('plain', 1, 'applied'),
    cut('first', 3, 'applied', 'recent'),
    cut('ignored', 4, 'disabled', 'older'),
    cut('restored', 5, 'disabled', 'recent'),
    cut('queued', 7, 'pending', 'recent'),
    cut('last', 10, 'applied', 'recent'),
  ],
}
test('a highlighted batch includes retained audio ranges, with retimed cut seams', () => {
  const t = compile(project)
  const points = (id?: string) =>
    cutMarkers(project.operations, t, id).map(({ op, ordinal, start, end }) => [op.id, ordinal, start, end])
  assert.deepEqual(points(), [
    ['plain', undefined, 0.5, 0.5],
    ['first', undefined, 1, 1],
    ['last', undefined, 4, 4],
  ])
  assert.deepEqual(points('recent'), [
    ['plain', undefined, 0.5, 0.5],
    ['first', 1, 1, 1],
    ['restored', 2, 1.5, 2],
    ['queued', 3, 2.5, 3],
    ['last', 4, 4, 4],
  ])
  assert.deepEqual(points('missing'), points())
})
test('another deletion can hide a restored marker without renumbering the group', () => {
  const operations = [...project.operations, cut('cover', 5, 'applied')]
  const markers = cutMarkers(operations, compile({ ...project, operations }), 'recent')
  assert.deepEqual(
    markers.filter((m) => m.ordinal).map((m) => m.ordinal),
    [1, 3, 4],
  )
})
test('original view stays clean unless a group is explicitly selected', () => {
  const original = compile({ ...project, operations: [] })
  assert.deepEqual(cutMarkers(project.operations, original, undefined, true), [])
  assert.deepEqual(
    cutMarkers(project.operations, original, 'recent', true).map((m) => [m.start, m.end]),
    [
      [3, 4],
      [5, 6],
      [7, 8],
      [10, 11],
    ],
  )
})
