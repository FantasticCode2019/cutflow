import assert from 'node:assert/strict'
import test from 'node:test'
import { checkProject, blank, editSnapshot, serialize } from '../src/core/document'
import { compile } from '../src/core/timeline'
import {
  keyAt,
  layerPosition,
  layerPose,
  layerSize,
  layerValues,
  removeLayerKey,
  setLayerEasing,
  setLayerKey,
  validateLayer,
} from '../src/core/layers'
import { newLayer, layerSpan, placeLayer, splitLayer } from '../src/core/layerEditing'
import { insertClip } from '../src/core/rearrange'
import { priorSteps, restoreSteps } from '../src/core/history'
import { projectText } from '../src/desktop/projectStore'
import { toRecipe } from '../src/core/interchange'
import type { Asset, Operation, Project } from '../src/core/types'

const main: Asset = {
  id: 'v',
  kind: 'video',
  duration: 12,
  path: 'v.mp4',
  name: 'v',
  url: '',
  hasAudio: true,
  width: 320,
  height: 180,
  fps: 30,
}
const media: Asset = { ...main, id: 'a', duration: 8, path: 'layer.mp4', name: 'layer' }
const base: Project = { ...blank(), assets: [main, media], sequence: [main.id] }
const t = compile(base)
const first = newLayer(t, media, 1, 5)
const doc = (...operations: Operation[]): Project => ({ ...base, operations })

test('explicit tracks render over legacy inserts independently of operation order', () => {
  const old: Operation = { ...first, id: 'old', layer: undefined }
  const p = doc(old, first)
  for (let track = 2; track <= 4; track++) {
    const next = newLayer(compile(p), media, 2, 4)
    assert.equal(next.layer.track, track)
    p.operations.unshift(next)
  }
  const all = checkProject(p)
  assert.deepEqual(
    all.overlays?.map((o) => o.layer?.track),
    [undefined, 1, 2, 3, 4],
  )
  assert.equal(all.clips.length, 1)
  assert.equal(all.clips[0].volume, 1)
  assert.throws(() => newLayer(all, media, 2, 3), /4 条/)
  assert.equal(newLayer(all, media, 5, 7).layer.track, 1)
  assert.throws(() => checkProject(doc(first, { ...first, id: 'another' })), /已有画面/)
  assert.equal(checkProject(doc(first, { ...first, id: 'another', status: 'disabled' })).overlays?.length, 1)
  assert.throws(() => toRecipe(p), /合成工程/)
})

test('layer coordinates, media-only parameters and keyframes are validated before rendering', () => {
  for (const bad of [
    { track: 0 },
    { track: 1.5 },
    { track: 5 },
    { scale: 0 },
    { scale: Infinity },
    { x: NaN },
    { rotation: 181 },
    { opacity: -1 },
    { keys: [] },
    { keys: [{ x: 30, y: 50, time: 9 }] },
    {
      keys: [
        { x: 10, y: 10, time: 3 },
        { x: 1, y: 1, time: 2 },
      ],
    },
  ]) {
    assert.throws(
      () => checkProject(doc({ ...first, status: 'disabled', layer: { ...first.layer, ...bad } })),
      /叠加|关键帧/,
    )
  }
  assert.throws(() => checkProject(doc({ ...first, kind: 'cut' })), /轨道/)
  assert.throws(
    () =>
      validateLayer(
        { ...first.layer, keys: Array.from({ length: 17 }, (_, i) => ({ time: i / 30, x: 10, y: 10 })) },
        8,
      ),
    /关键帧/,
  )
  assert.deepEqual(layerSize({ width: 90, height: 160 }, { width: 1280, height: 720 }, 50), {
    width: 202,
    height: 360,
  })
})

test('keyframes interpolate on the media clock, survive a split and resume after an insertion', () => {
  let layer = setLayerKey(first.layer, 0, { x: 20, y: 50 })
  layer = setLayerKey(layer, 4, { x: 80, y: 20 })
  const op = { ...first, layer }
  assert.deepEqual(layerPosition(layer, 2), { x: 50, y: 35 })
  assert.deepEqual(layerPosition(layer, 12), { x: 80, y: 20 })
  const revised = layerPose(layer, 0.005, { x: 10 })
  assert.deepEqual(
    revised.keys?.map((k) => k.time),
    [0, 4],
  )
  assert.equal(layer.keys?.[0].x, 20)
  assert.equal(layerPose(layer, 1, { rotation: 20 }).keys?.length, 3)
  const pieces = splitLayer(t, op, media, 3)
  assert.deepEqual(
    checkProject(doc(...pieces)).overlays?.map((o) => [o.start, o.end, o.mediaOffset ?? 0]),
    [
      [1, 3, 0],
      [3, 5, 2],
    ],
  )
  const result = insertClip(doc(op), media.id, { time: 3 })
  const resumed = checkProject(result.project).overlays![1]
  assert.deepEqual([resumed.start, resumed.end, resumed.mediaOffset], [11, 13, 2])
  assert.deepEqual(layerPosition(resumed.layer!, resumed.mediaOffset!), { x: 50, y: 35 })
  assert.throws(() => splitLayer(t, op, media, 5), /一帧/)
})

test('moving an overlay uses output seconds across speed changes and cuts', () => {
  const p = doc(
    { id: 'f', kind: 'speed', start: 0, end: 4, value: 2, status: 'applied' },
    { id: 'c', kind: 'cut', start: 5, end: 7, status: 'applied' },
  )
  const edited = compile(p)
  const placed = placeLayer(edited, first, media, 1, 4, 2, 3)
  assert.deepEqual([placed.start, placed.end, placed.layer.track], [2, 9, 3])
  assert.deepEqual(layerSpan(edited, placed, media), { start: 1, end: 5, length: 4, offset: 2 })
  assert.throws(() => placeLayer(edited, first, media, 1, 4, 5), /素材剩余/)
  assert.throws(() => placeLayer(edited, first, media, 7, 2, 0), /超出成片/)
})

test('v3 is sticky for saved variants and undo only, without changing a plain v1 or v2 document', () => {
  const p = doc({ ...first, layer: setLayerKey(first.layer, 2) })
  const history = priorSteps([
    { project: p, action: '叠加' },
    { project: base, action: '删除' },
  ])
  const later = { ...base, revision: 1 }
  const saved = JSON.parse(projectText(later, history))
  assert.equal(saved.version, 3)
  const restored = restoreSteps(
    saved.undo,
    later,
    new Map([
      ['v', 'v'],
      ['a', 'a'],
    ]),
  )
  assert.deepEqual(restored[0].project.operations, p.operations)
  assert.equal(
    JSON.parse(serialize({ ...base, versions: [{ id: 'x', name: 'x', ...editSnapshot(p) }] })).version,
    3,
  )
  assert.equal(JSON.parse(serialize(p)).version, 3)
  assert.equal(JSON.parse(serialize(base)).version, 1)
  assert.equal(JSON.parse(serialize({ ...base, ranges: [{ in: 1, out: 2 }] })).version, 2)
})

test('a shared pose key captures all interpolated fields and a near-frame edit never drifts untouched values', () => {
  const still = layerPose(first.layer, 1, { rotation: -90, opacity: 0, scale: 50 })
  assert.equal(still.keys, undefined)
  let animated = setLayerKey(still, 0, { x: 10, y: 90 })
  animated = layerPose(animated, 4, { x: 90, y: 10, rotation: 90, opacity: 100, scale: 150 })
  const middle = { x: 50, y: 50, scale: 100, rotation: 0, opacity: 50 }
  assert.deepEqual(layerValues(animated, 2), middle)
  assert.deepEqual(layerValues(animated, -1), { x: 10, y: 90, scale: 50, rotation: -90, opacity: 0 })
  assert.deepEqual(layerValues(animated, 6), { x: 90, y: 10, scale: 150, rotation: 90, opacity: 100 })
  const inserted = layerPose(animated, 2, { opacity: 60 })
  const adjusted = layerPose(inserted, 2.015, { rotation: 30 })
  assert.equal(adjusted.keys!.length, 3)
  assert.deepEqual(layerValues(adjusted, 2), { ...middle, opacity: 60, rotation: 30 })
  assert.deepEqual(layerValues(animated, 2), middle)
  assert.equal(keyAt(adjusted, 2.02), undefined)
  const single = removeLayerKey(removeLayerKey(adjusted, 0), 4)
  const frozen = removeLayerKey(single, 2)
  assert.equal(frozen.keys, undefined)
  assert.deepEqual(layerValues(frozen, 0), { ...middle, opacity: 60, rotation: 30 })
  assert.equal(removeLayerKey(animated, 1), animated)
})

test('each outgoing curve uses the media clock through a split, slip and trim and holds the exact end key', () => {
  const curveSamples = [
    ['linear', 0.25, 0.75],
    ['ease-in', 0.0625, 0.5625],
    ['ease-out', 0.4375, 0.9375],
    ['ease-in-out', 0.125, 0.875],
    ['hold', 0, 0],
  ] as const
  const v3 = {
    ...first.layer,
    keys: [
      { time: 1, x: 0, y: 0 },
      { time: 5, x: 100, y: 100 },
    ],
  }
  const end = layerPose(v3, 5, { scale: 142, rotation: 180, opacity: 0 })
  for (const [curve, a, b] of curveSamples) {
    const layer = setLayerEasing(end, 1, curve)
    const op = placeLayer(t, { ...first, layer }, media, 0, 4, 1)
    const [before, after] = splitLayer(t, op, media, 2)
    for (const [piece, progress] of [
      [before, a],
      [after, b],
    ] as const) {
      const time = piece.mediaOffset! + 1
      assert.deepEqual(layerValues(piece.layer, time), {
        x: progress * 100,
        y: progress * 100,
        scale: 42 + 100 * progress,
        rotation: 180 * progress,
        opacity: 100 - 100 * progress,
      })
    }
    const revised = layerPose(layer, 1, { x: 12 })
    assert.equal(revised.keys![0].easing ?? 'linear', curve)
    assert.deepEqual(layerValues(layer, 5), { x: 100, y: 100, scale: 142, rotation: 180, opacity: 0 })
    assert.deepEqual(layerValues(layer, 5 - 1e-12), layerValues(layer, 5))
    assert.equal(layerValues(layer, 1).scale, first.layer.scale)
    assert.equal(setLayerEasing(layer, 1, 'linear').keys![0].easing, undefined)
  }
  assert.throws(() => setLayerEasing(end, 2, 'hold'), /关键帧/)
  assert.deepEqual(layerValues(v3, 2), { x: 25, y: 25, scale: 42, rotation: 0, opacity: 100 })
})

test('malformed transform keys fail validation even on hidden layers, and the nearest key wins', () => {
  for (const bad of [
    { opacity: 101 },
    { scale: 0 },
    { rotation: 181 },
    { opacity: null },
    { scale: '50' },
    { rotation: NaN },
    { easing: 'toString' },
    { easing: '__proto__' },
    { easing: ['linear'] },
  ]) {
    const layer = { ...first.layer, keys: [{ time: 0, x: 10, y: 20, ...bad }] } as typeof first.layer
    assert.throws(() => checkProject(doc({ ...first, layer, status: 'disabled' })), /关键帧/)
  }
  const crowded = {
    ...first.layer,
    keys: Array.from({ length: 16 }, (_, i) => ({ time: i * 0.02, x: i, y: 5 })),
  }
  assert.equal(keyAt(crowded, 0.015)?.x, 1)
  assert.equal(layerPose(crowded, 0.015, { scale: 90 }).keys![1].scale, 90)
  assert.throws(() => setLayerKey(crowded, 2), /16/)
})

test('animated transforms and curves require v4 even in variants or the saved undo suffix', () => {
  const key = setLayerKey(first.layer, 0)
  const legacy = doc({ ...first, layer: key })
  for (const layer of [
    layerPose(key, 1, { opacity: 0 }),
    layerPose(key, 1, { rotation: -45 }),
    layerPose(key, 1, { scale: 50 }),
    setLayerEasing(key, 0, 'ease-out'),
  ]) {
    const project = doc(first, { ...first, id: 'edited', status: 'disabled', layer })
    checkProject(project)
    const text = JSON.parse(serialize(project))
    assert.equal(text.version, 4)
    assert.deepEqual(text.operations[1].layer, layer)
    const history = priorSteps([
      { project, action: '动画' },
      { project: base, action: '移除' },
    ])
    const saved = JSON.parse(projectText(base, history))
    assert.equal(saved.version, 4)
    const restored = restoreSteps(
      saved.undo,
      { ...base, revision: 1 },
      new Map([
        ['v', 'v'],
        ['a', 'a'],
      ]),
    )
    assert.deepEqual(restored[0].project.operations, project.operations)
    assert.equal(
      JSON.parse(serialize({ ...legacy, versions: [{ id: 'v4', name: 'motion', ...editSnapshot(project) }] }))
        .version,
      4,
    )
  }
  const trimmed = { ...editSnapshot(base), ranges: [{ in: 1, out: 4 }] }
  assert.equal(
    JSON.parse(serialize({ ...legacy, versions: [{ id: 'simple', name: 'cut', ...trimmed }] })).version,
    3,
  )
})
