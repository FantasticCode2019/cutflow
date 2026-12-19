import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nearestSnap, snapPoints } from '../src/core/snapping'
import { compile } from '../src/core/timeline'
import { blank } from '../src/core/document'
import type { Asset, Project } from '../src/core/types'

const a: Asset = {
  id: 'a',
  kind: 'video',
  duration: 5,
  name: 'a',
  path: 'a',
  url: '',
  hasAudio: true,
  width: 100,
  height: 100,
  fps: 30,
}

test('snap points follow edited clip and caption edges and merge coincident targets', () => {
  const p: Project = {
    ...blank(),
    assets: [a],
    sequence: ['a', 'a'],
    operations: [
      { kind: 'cut', id: 'cut', start: 1, end: 3, status: 'applied' },
      { kind: 'speed', id: 'rate', start: 3, end: 5, value: 2, status: 'applied' },
      { kind: 'caption', id: 'caption', start: 3, end: 4, status: 'applied', text: 'hi' },
      { kind: 'caption', id: 'hidden', start: 1, end: 3, status: 'applied', text: 'deleted' },
      {
        kind: 'effect',
        id: 'fx',
        effect: 'subtitle',
        start: 6,
        end: 7,
        text: 'example',
        params: { style: 'pop' },
        status: 'applied',
      },
    ],
  }
  assert.deepEqual(
    snapPoints(compile(p)).map((p) => [p.time, p.label]),
    [
      [0, '片头'],
      [1, '切点'],
      [1.5, '字幕结束'],
      [2, '切点'],
      [3, '字幕开始'],
      [4, '字幕结束'],
      [7, '片尾'],
    ],
  )
  assert.deepEqual(snapPoints(compile(blank())), [])
})

test('overlapping shots expose both sides of a transition, sorted on the output clock', () => {
  const p: Project = {
    ...blank(),
    assets: [a],
    sequence: ['a', 'a'],
    operations: [
      {
        kind: 'effect',
        effect: 'transition',
        id: 'fx',
        start: 0,
        end: 10,
        params: { style: 'fade', duration: 0.4 },
        status: 'applied',
      },
    ],
  }
  assert.deepEqual(
    snapPoints(compile(p)).map((p) => p.time),
    [0, 4.6, 5, 9.6],
  )
})

test('nearest target uses a six-pixel radius at any zoom and resolves ties consistently', () => {
  const points = [0, 1, 1.125, 2].map((time) => ({ time, label: '切点' }))
  assert.equal(nearestSnap(points, 1.0625, 80), points[1])
  assert.equal(nearestSnap(points, 1.09, 80), points[2])
  assert.equal(nearestSnap(points, 1.09, 400), undefined)
  assert.equal(nearestSnap(points, 1.06, 100), points[1])
  assert.equal(nearestSnap(points, 1.061, 100), undefined)
  assert.equal(nearestSnap(points, 0.01, 100), points[0])
  assert.equal(nearestSnap(points, 2, 100), points[3])
  assert.equal(nearestSnap(points, 2, 0), undefined)
  assert.equal(nearestSnap([], 1, 100), undefined)
})
