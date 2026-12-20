import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, checkProject, editSnapshot, serialize } from '../src/core/document'
import { appendEdit, openHistory, restoreEdit } from '../src/core/editorHistory'
import { effectDraft } from '../src/core/effects'
import { priorSteps } from '../src/core/history'
import { newLayer, newSticker } from '../src/core/layerEditing'
import { layerValues, setLayerKey } from '../src/core/layers'
import { moveClip } from '../src/core/rearrange'
import { trackingAt, validateTracking, type Tracking } from '../src/core/tracking'
import { trackingOperations, trackingSession } from '../src/core/trackingEdit'
import type { Asset, Operation, Project, Timeline } from '../src/core/types'
import { projectText } from '../src/desktop/projectStore'

const video: Asset = {
  kind: 'video',
  id: 'a',
  name: 'a.mp4',
  path: '/a.mp4',
  url: '',
  duration: 12,
  width: 1920,
  height: 1080,
  hasAudio: true,
  fps: 30,
}
const gif: Asset = {
  ...video,
  id: 'b',
  name: 'heart.gif',
  path: '/heart.gif',
  duration: 0.4,
  gif: true,
  hasAudio: false,
}
const key = (time: number, x: number, y = 50) => ({ time, x, y })
const keys = [key(0, 10), key(4, 90)]
const movie = (): Project => ({ ...blank(), assets: [video], sequence: [video.id] })
function fast() {
  const p = movie()
  p.operations.push({ id: 'fast', kind: 'speed', value: 2, start: 0, end: 12, status: 'applied' })
  return p
}
function stickerMovie() {
  const p = fast()
  p.assets.push(gif)
  const sticker = newSticker(checkProject(p), gif, 1, 5)
  sticker.mediaOffset = 0.5
  p.operations.push(sticker)
  return { p, sticker }
}
function tracked() {
  const p = fast()
  const session = trackingSession(p, checkProject(p), 0, undefined, [1, 5])
  p.operations = trackingOperations(p, session, { ...session.initial, keys })
  return p
}
function center(t: Timeline, time: number) {
  const effect = t.effects!.find((o) => o.start <= time && o.end > time)!
  const tracking = effect.tracking!
  return trackingAt(tracking.keys, time - effect.start + (tracking.offset ?? 0)).x
}

test('a GIF correction splits only the selected interval and keeps both original tails and the loop clock', () => {
  const { p, sticker } = stickerMovie()
  sticker.layer.keys = [
    { ...key(0.5, 10), scale: 10, rotation: -30, opacity: 10 },
    { ...key(2.5, 50), scale: 30, rotation: 0, opacity: 50 },
    { ...key(4.5, 90), scale: 50, rotation: 30, opacity: 90 },
  ]
  const before = structuredClone(p)
  const session = trackingSession(p, checkProject(p), 0, sticker, [2, 4])
  assert.deepEqual(
    [session.clip.sourceStart, session.clip.sourceEnd, session.sticker!.mediaOffset],
    [4, 8, 1.5],
  )
  const operations = trackingOperations(p, session, {
    ...session.initial,
    keys: [{ ...key(0.5, 80, 80), auto: true }, key(1.5, 10, 10)],
  })
  const t = checkProject({ ...p, operations })
  const [left, middle, right] = t.overlays!
  assert.deepEqual(
    t.overlays!.map((o) => [o.start, o.end, o.mediaOffset]),
    [
      [1, 2, 0.5],
      [2, 4, 1.5],
      [4, 5, 3.5],
    ],
  )
  assert.equal(middle.id, sticker.id)
  assert.deepEqual(left.layer, sticker.layer)
  assert.deepEqual(right.layer, sticker.layer)
  // Only a position correction was requested. Keep the transform animation,
  // and hold the nearest tracked center at either edge of the selection.
  for (const [at, expected] of [
    [1.5, 80],
    [2, 80],
    [2.5, 45],
    [3, 10],
    [3.25, 10],
  ]) {
    assert.deepEqual(layerValues(middle.layer!, at), {
      ...layerValues(sticker.layer, at),
      x: expected,
      y: expected,
    })
  }
  assert.deepEqual(p, before)
  const applied = appendEdit(openHistory(p, 'before'), { operations }, 'track')
  const undone = restoreEdit(applied, 0)!
  assert.deepEqual(undone.edited, checkProject(p))
  assert.deepEqual(restoreEdit(undone, 1)!.edited, t)
})

test('unrelated sticker frames do not consume the edited segment budget and manual moves override automatic positions', () => {
  const { p, sticker } = stickerMovie()
  sticker.layer.keys = Array.from({ length: 16 }, (_, i) => key(0.5 + i / 30, 10 + i))
  const session = trackingSession(p, checkProject(p), 0, sticker, [2, 4])
  const operations = trackingOperations(p, session, {
    ...session.initial,
    keys: [{ ...key(0, 65), auto: true }],
  })
  const middle = checkProject({ ...p, operations }).overlays![1].layer!
  assert.equal(layerValues(middle, 2).x, 65)
  const scaled = setLayerKey(middle, 1.5, { scale: 32 })
  assert.equal(scaled.keys!.find((k) => k.time === 1.5)!.auto, true)
  const corrected = setLayerKey(scaled, 1.5, { x: 42 })
  assert(!corrected.keys!.find((k) => k.time === 1.5)!.auto)
  assert.equal(layerValues(corrected, 1.5).scale, 32)
  assert.throws(
    () =>
      trackingOperations(p, session, {
        ...session.initial,
        keys: Array.from({ length: 17 }, (_, i) => key(i / 10, 50)),
      }),
    /16/,
  )
})

test('mask keys follow source frames through deleted material, rate changes and shot reordering', () => {
  const p = tracked()
  const mask = p.operations[1]
  assert.deepEqual([mask.start, mask.end, mask.tracking!.speed], [2, 10, 2])
  const changed = checkProject({
    ...p,
    operations: [
      ...p.operations,
      { id: 'cut', kind: 'cut', start: 4, end: 5, status: 'applied' },
      { id: 'slow', kind: 'speed', value: 0.5, start: 6, end: 12, status: 'applied' },
    ],
  })
  assert.deepEqual(
    changed.effects!.map((o) => [o.start, o.end]),
    [
      [1, 2],
      [2, 2.5],
      [2.5, 10.5],
    ],
  )
  assert.deepEqual(
    [1, 2, 2.5, 6.5].map((time) => center(changed, time)),
    [10, 40, 50, 70],
  )
  const split: Project = {
    ...p,
    operations: [...p.operations, { id: 'split', kind: 'split', start: 6, end: 6, status: 'applied' }],
  }
  assert.equal(checkProject(split).effects!.length, 1)
  const moved = moveClip(split, 1, 0)!.project
  const t = checkProject(moved)
  assert.deepEqual(
    t.clips.map((c) => [c.in, c.out]),
    [
      [6, 12],
      [0, 6],
    ],
  )
  assert.deepEqual(
    [0, 1, 4, 5].map((time) => center(t, time)),
    [50, 70, 10, 30],
  )
  assert.deepEqual(mask.tracking!.keys, keys)
})

test('replacing the middle of a tracked mask retains interpolated boundaries and the original right-hand phase', () => {
  const p = tracked()
  const target = p.operations[1]
  const session = trackingSession(p, checkProject(p), 0, target, [2, 4])
  assert.deepEqual(session.initial.keys, [
    { ...key(0, 30), auto: true },
    { ...key(2, 70), auto: true },
  ])
  const operations = trackingOperations(p, session, {
    ...session.initial,
    kind: 'blur',
    strength: 12,
    keys: [key(0, 5)],
  })
  const t = checkProject({ ...p, operations })
  assert.deepEqual(
    t.effects!.map((o) => [o.start, o.end, o.effect]),
    [
      [1, 2, 'mosaic'],
      [2, 4, 'blur'],
      [4, 5, 'mosaic'],
    ],
  )
  assert.deepEqual(
    [1.5, 2, 3.5, 4, 4.5].map((time) => center(t, time)),
    [20, 5, 5, 70, 80],
  )
  assert.equal(t.effects![1].params!.sigma, 12)
  assert.equal(t.effects![1].id, target.id)
  assert.equal(t.effects![2].tracking!.offset, 3)
})

test('static masks retain their legacy coordinates and project versions advance only when tracking data is present', () => {
  const p = movie()
  const target = effectDraft('mosaic', p, 0, 10)
  Object.assign(target.params!, { x: 25, y: 100, width: 20, height: 40 })
  p.operations = [target]
  const original = serialize(p)
  assert.equal(JSON.parse(original).version, 1)
  const session = trackingSession(p, checkProject(p), 0, target)
  assert.deepEqual(session.initial.keys, [{ ...key(0, 30, 80), auto: true }])
  const next = { ...p, operations: trackingOperations(p, session, session.initial) }
  assert.equal(JSON.parse(serialize(next)).version, 10)
  assert.deepEqual(next.operations[0].params, target.params)
  assert.equal(serialize(p), original)
  const versions = [{ id: 'v', name: 'edited', ...editSnapshot(next) }]
  assert.equal(JSON.parse(serialize({ ...p, versions })).version, 10)
  const history = priorSteps([
    { project: next, action: 'track' },
    { project: { ...p, revision: 1 }, action: 'clear' },
  ])
  assert.equal(JSON.parse(projectText({ ...p, revision: 1 }, history)).version, 10)
  const { p: stickerProject, sticker } = stickerMovie()
  sticker.layer.keys = [key(0, 15)]
  assert.equal(JSON.parse(serialize(stickerProject)).version, 6)
  sticker.layer.keys[0].auto = true
  assert.equal(JSON.parse(serialize(stickerProject)).version, 10)
})

test('tracking rejects locked targets, missing sources, non-sticker overlays and selections outside the shared shot', () => {
  const { p, sticker } = stickerMovie()
  const t = checkProject(p)
  assert.throws(() => trackingSession({ ...p, trackLocks: ['effect'] }, t, 0), /锁定/)
  assert.throws(() => trackingSession({ ...p, trackLocks: ['layer-1'] }, t, 0, sticker), /锁定/)
  assert.doesNotThrow(() => trackingSession({ ...p, trackLocks: ['layer-2', 'effect'] }, t, 0, sticker))
  assert.throws(
    () => trackingSession({ ...p, assets: [video, { ...gif, offline: true }] }, t, 0, sticker),
    /连接/,
  )
  assert.throws(() => trackingSession({ ...p, assets: [{ ...video, offline: true }, gif] }, t, 0), /连接/)
  assert.throws(() => trackingSession(p, t, 0, newLayer(t, gif, 1)), /贴纸/)
  assert.throws(() => trackingSession(p, t, 0, { ...sticker, status: 'disabled' }), /启用/)
  assert.throws(() => trackingSession(p, t, 0, sticker, [0, 3]), /时间范围/)
  assert.throws(() => trackingSession(p, t, 0, sticker, [1, 1.001]), /一帧/)
  assert.throws(() => trackingSession(p, t, 1), /主轨/)
})

test('tracking data and effect drafts reject malformed, out-of-order and out-of-scope inputs atomically', () => {
  const p = movie()
  const session = trackingSession(p, checkProject(p), 0, undefined, [2, 6])
  for (const bad of [
    null,
    {},
    { keys: [] },
    { keys, extra: 'x' },
    { keys, speed: 0 },
    { keys, offset: -1 },
    { keys, offset: Infinity },
    { keys: [key(0, NaN)] },
    { keys: [key(-1, 20)] },
    { keys: [key(0, 101)] },
    { keys: [key(0, 50, -1)] },
    { keys: [key(1, 20), key(1, 50)] },
    { keys: [{ ...key(0, 50), auto: 0 }] },
    { keys: [{ ...key(0, 50), scale: 1 }] },
    { keys: Array.from({ length: 65 }, (_, i) => key(i, 50)) },
  ]) {
    assert.throws(() => validateTracking(bad as Tracking))
  }
  const draft = { ...session.initial, keys }
  for (const patch of [
    { width: 0 },
    { height: 101 },
    { strength: 3 },
    { strength: 97 },
    { kind: 'blur' as const, strength: 61 },
    { keys: [key(4.1, 50)] },
  ]) {
    assert.throws(() => trackingOperations(p, session, { ...draft, ...patch }))
  }
  const invalid: Operation[] = [
    effectDraft('color', p, 0, 1),
    { id: 'cut', kind: 'cut', start: 0, end: 1, status: 'disabled' },
  ]
  for (const op of invalid)
    assert.throws(() => checkProject({ ...p, operations: [{ ...op, tracking: { keys } }] }), /跟踪/)
  assert.deepEqual(p.operations, [])
})
