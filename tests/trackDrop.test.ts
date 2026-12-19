import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from '../src/core/document'
import { compile } from '../src/core/timeline'
import { changesOrder, dropPoints, nearestDrop, scrollSpeed } from '../src/core/trackDrop'
import type { Project } from '../src/core/types'

const p: Project = {
  ...blank(),
  assets: [
    {
      id: 'a',
      path: 'a.mp4',
      name: 'a.mp4',
      url: '',
      kind: 'video',
      width: 480,
      height: 270,
      fps: 30,
      duration: 4,
      hasAudio: true,
    },
  ],
  sequence: ['a', 'a'],
  operations: [
    { id: 'cut', kind: 'cut', start: 1, end: 2, status: 'applied' },
    { id: 'speed', kind: 'speed', start: 2, end: 4, value: 2, status: 'applied' },
    { id: 'cap', kind: 'caption', start: 4.5, end: 5, text: '字幕', status: 'applied' },
  ],
}

test('insertion uses edited starts and the end slot, independent of subtitles or repeated assets', () => {
  const points = dropPoints(compile(p))
  assert.deepEqual(points, [
    { time: 0, before: 0 },
    { time: 1, before: 1 },
    { time: 2, before: 2 },
    { time: 6, before: 3 },
  ])
  assert.equal(nearestDrop(points, -0.2).before, 0)
  assert.equal(nearestDrop(points, 1.5).before, 1)
  assert.equal(nearestDrop(points, 1.51).before, 2)
  assert.equal(nearestDrop(points, 5.9).before, 3)
  assert.equal(nearestDrop(points, 6.1).before, 3)
  assert.equal(nearestDrop(dropPoints(compile(blank())), 7).before, 0)
})

test('overlapping clip starts keep their original index when sorted by display time', () => {
  const t = compile({
    ...p,
    operations: [
      { id: 'level', kind: 'volume', start: 3.8, end: 4, value: 0.4, status: 'applied' },
      {
        id: 'fx',
        kind: 'effect',
        effect: 'transition',
        start: 0,
        end: 8,
        params: { style: 'fade', duration: 0.5 },
        status: 'applied',
      },
    ],
  })
  const points = dropPoints(t)
  assert.deepEqual(
    points.map((point) => point.before),
    [0, 2, 1, 3],
  )
  assert.equal(nearestDrop(points, 3.48).before, 2)
  assert.equal(nearestDrop(points, 3.82).before, 1)
  assert.equal(t.clips[1].start, 3.8)
})

test('dropping just before or after the same clip does not request a reorder', () => {
  assert.equal(changesOrder(1, 0), true)
  assert.equal(changesOrder(1, 1), false)
  assert.equal(changesOrder(1, 2), false)
  assert.equal(changesOrder(1, 3), true)
  assert.equal(changesOrder(2, 3), false)
})

test('dragging from a disjoint selection collects all clips even beside the grabbed handle', () => {
  assert.equal(changesOrder([0, 2], 3), true)
  assert.equal(changesOrder([0, 2], 0), true)
  assert.equal(changesOrder([1, 2], 2), false)
  assert.equal(changesOrder([1, 2], 3), false)
  assert.equal(changesOrder([1, 2], 0), true)
})

test('only edges inside the viewport scroll, with symmetric acceleration', () => {
  assert.equal(scrollSpeed(-1, 900), 0)
  assert.equal(scrollSpeed(901, 900), 0)
  assert.equal(scrollSpeed(450, 900), 0)
  assert.equal(scrollSpeed(30, 60), 0)
  assert.ok(scrollSpeed(2, 900) < scrollSpeed(20, 900))
  assert.ok(scrollSpeed(20, 900) < 0)
  assert.equal(scrollSpeed(880, 900), -scrollSpeed(20, 900))
})
