import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compile, toOutput, toSource, validate } from '../src/core/timeline'
import type { Asset, Operation, Project } from '../src/core/types'

const video: Asset = {
  id: 'a',
  name: 'movie.mp4',
  kind: 'video',
  duration: 10,
  path: 'a',
  url: '',
  width: 1280,
  height: 720,
  fps: 24,
  hasAudio: true,
}
const project: Project = {
  version: 1,
  revision: 3,
  name: '剪辑',
  ratio: 'original',
  assets: [video, { ...video, id: 'b', duration: 6 }, { ...video, id: 'm', kind: 'audio' }],
  sequence: ['a', 'b', 'a'],
  operations: [],
}
type Op = Pick<Operation, 'kind' | 'start' | 'end'> & Partial<Operation>
function timeline(...ops: Op[]) {
  return compile({
    ...project,
    operations: ops.map((op, i) => ({ id: String(i), status: 'applied', ...op })),
  })
}

test('repeated sources retain local in/out points across cuts and retiming', () => {
  const t = timeline(
    { kind: 'cut', start: 8, end: 12 },
    { kind: 'speed', start: 14, end: 20, value: 2 },
    { kind: 'volume', start: 12, end: 16, value: 0 },
    { kind: 'split', start: 21, end: 21 },
  )
  assert.equal(t.sourceDuration, 26)
  assert.equal(t.duration, 19)
  assert.deepEqual(
    t.clips.map((c) => [c.assetId, c.in, c.out, c.start, c.end, c.volume]),
    [
      ['a', 0, 8, 0, 8, 1],
      ['b', 2, 4, 8, 10, 0],
      ['b', 4, 6, 10, 11, 0],
      ['a', 0, 4, 11, 13, 1],
      ['a', 4, 5, 13, 14, 1],
      ['a', 5, 10, 14, 19, 1],
    ],
  )
  assert.ok(t.clips[4].opIds.includes('3') && t.clips[5].opIds.includes('3'))
  assert.equal(toSource(t, 8), 12)
  assert.equal(toSource(t, 8, 'left'), 8)
  for (const point of [8, 10, 12]) assert.equal(toOutput(t, point), 8)
  for (let i = 0; i <= 190; i++) {
    assert.ok(Math.abs(toOutput(t, toSource(t, i / 10)) - i / 10) < 1e-8)
  }
})

test('overlapping effects use list order, cuts use union, disabled and pending instructions are inert', () => {
  const t = timeline(
    { kind: 'speed', start: 3, end: 8, value: 2 },
    { kind: 'speed', start: 1, end: 5, value: 0.5 },
    { kind: 'zoom', start: 2, end: 4, value: 1.5 },
    { kind: 'cut', start: 10, end: 14 },
    { kind: 'cut', start: 12, end: 16 },
    { kind: 'cut', start: 0, end: 3, status: 'disabled' },
    { kind: 'volume', start: 1, end: 3, status: 'pending', value: 0 },
  )
  assert.equal(t.duration, 22.5)
  const overlap = t.clips.find((c) => c.sourceStart <= 3 && c.sourceEnd > 3)!
  assert.equal(overlap.speed, 0.5)
  assert.equal(overlap.zoom, 1.5)
  assert.ok(overlap.opIds.includes('1') && !overlap.opIds.includes('0'))
  assert.ok(t.clips.every((c) => c.volume === 1 && c.assetId === 'a'))
})

test('subtitle and music anchors reflow on cut/restore without extra video fragments', () => {
  const ops: Op[] = [
    { kind: 'caption', start: 2, end: 8, text: '海边' },
    { kind: 'caption', start: 4, end: 5, text: '街角' },
    { kind: 'music', start: 4, end: 10, assetId: 'm' },
    { kind: 'speed', start: 0, end: 10, value: 2 },
  ]
  const cut = timeline(...ops, { kind: 'cut', start: 3, end: 6 })
  assert.equal(cut.clips.length, 4)
  assert.deepEqual(cut.captions, [{ id: '0', start: 1, end: 2.5, text: '海边' }])
  assert.deepEqual(cut.music, [{ id: '2', start: 1.5, end: 3.5, assetId: 'm', volume: 0.25 }])
  const restored = timeline(...ops)
  assert.equal(restored.clips.length, 3)
  assert.equal(restored.captions[1].start, 2)
  assert.equal(restored.music[0].end, 5)
})

test('motion is opt-in and later overlapping motion controls its own clips', () => {
  const t = timeline(
    { kind: 'motion', start: 0, end: 10, value: 1.08 },
    { kind: 'motion', start: 2, end: 6, value: 1.25 },
    { kind: 'motion', start: 4, end: 7, value: 1.5, status: 'pending' },
  )
  assert.deepEqual(
    t.clips.slice(0, 3).map((c) => [c.motion, c.opIds]),
    [
      [1.08, ['0']],
      [1.25, ['1']],
      [1.08, ['0']],
    ],
  )
  assert.ok(t.clips.slice(3).every((c) => !('motion' in c)))
})

test('B-roll is capped to its own duration in retimed output and fades do not split the main picture', () => {
  const t = timeline(
    { kind: 'speed', start: 0, end: 10, value: 0.5 },
    { kind: 'overlay', start: 1, end: 8, assetId: 'b' },
    { kind: 'fade', start: 3, end: 3.25 },
    { kind: 'cut', start: 10, end: 16 },
    { kind: 'overlay', start: 11, end: 12, assetId: 'a' },
    { kind: 'fade', start: 12, end: 13 },
  )
  assert.equal(t.clips.length, 2)
  assert.deepEqual(t.overlays, [{ id: '1', start: 2, end: 8, assetId: 'b' }])
  assert.deepEqual(t.fades, [{ id: '2', start: 6, end: 6.5 }])
})

test('mapping clamps outside the visible range, including an empty sequence', () => {
  const t = timeline({ kind: 'cut', start: 0, end: 2 }, { kind: 'cut', start: 18, end: 26 })
  assert.equal(toSource(t, -3), 2)
  assert.equal(toSource(t, 30), 18)
  assert.equal(toOutput(t, -3), 0)
  assert.equal(toOutput(t, 26), 16)
  const empty = timeline({ kind: 'cut', start: 0, end: 26 })
  assert.equal(toSource(empty, 0), 0)
  assert.equal(toOutput(empty, 26), 0)
  assert.equal(compile({ ...project, sequence: [] }).duration, 0)
  assert.throws(() => compile({ ...project, sequence: ['missing'] }), /不存在/)
})

test('decimal timecodes map to the correct edge despite floating-point accumulation', () => {
  const t = timeline({ kind: 'speed', start: 0, end: 0.2, value: 2 }, { kind: 'cut', start: 0.4, end: 0.8 })
  assert.equal(toSource(t, 0.3), 0.8)
  assert.equal(toSource(t, 0.3, 'left'), 0.4)
})

test('invalid edits never reach preview or render', () => {
  const draft: Operation = { id: 'x', kind: 'cut', start: 0, end: 1, status: 'pending' }
  const invalid: Partial<Operation>[] = [
    { id: '' },
    { start: NaN },
    { start: -1 },
    { end: 0 },
    { end: Infinity },
    { end: 27 },
    { kind: 'split' },
    { kind: 'split', start: 0, end: 0 },
    { kind: 'caption', text: '  ' },
    { kind: 'zoom', value: 3.01 },
    { kind: 'volume', value: -0.01 },
    { kind: 'speed', value: 0.24 },
    { kind: 'speed' },
    { kind: 'speed', value: 4.1 },
    { kind: 'music', assetId: 'a' },
    { kind: 'overlay', assetId: 'm' },
    { kind: 'overlay', assetId: 'missing' },
    { kind: 'motion', value: 0.99 },
    { kind: 'motion', value: 1.51 },
    { kind: 'motion' },
    { kind: 'fade', end: 0 },
    { cueId: ' ' },
  ]
  for (const fields of invalid) assert.throws(() => validate({ ...draft, ...fields }, project))
})
