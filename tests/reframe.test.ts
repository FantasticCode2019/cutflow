import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, checkProject, serialize, editSnapshot } from '../src/core/document'
import {
  clipReframe,
  reframeAt,
  reframeRect,
  reframeRange,
  setClipReframe,
  validateReframe,
  type Reframe,
} from '../src/core/reframe'
import { delivery } from '../src/core/delivery'
import { copySelection, pasteSelection } from '../src/core/clipboard'
import { toRecipe } from '../src/core/interchange'
import { sliceTimeline } from '../src/core/proof'
import { moveClip } from '../src/core/rearrange'
import { editProject } from '../src/cli/edit'
import type { Project } from '../src/core/types'

const key = (time: number, x: number) => ({ time, x, y: 50 })
const pan = { x: 50, y: 50, keys: [key(1, 15), key(5, 85)] }
const p = (): Project => ({
  ...blank(),
  assets: [
    {
      id: 'm',
      name: 'a.mp4',
      kind: 'video',
      width: 1920,
      height: 1080,
      url: '',
      path: '/a.mp4',
      duration: 10,
      hasAudio: true,
      fps: 30,
    },
  ],
  sequence: ['m', 'm'],
  ranges: [
    { in: 1, out: 5 },
    { in: 1, out: 5 },
  ],
})
test('portrait window fills and clamps on either axis before a centered zoom', () => {
  const asset = p().assets[0]
  const edge = reframeRect(asset, { x: 100, y: 0 })
  assert.equal(edge.width, (100 * 81) / 256)
  assert.equal(edge.x + edge.width, 100)
  assert.equal(edge.y, 0)
  assert.equal(edge.height, 100)
  const zoomed = reframeRect(asset, { x: 100, y: 0 }, 2)
  assert.equal(zoomed.x + zoomed.width / 2, edge.x + edge.width / 2)
  const tall = reframeRect({ width: 480, height: 1600 }, { x: 0, y: 0 })
  assert.equal(tall.width, 100)
  assert.equal(tall.y, 0)
  assert.equal(reframeAt(pan, 0).x, 15)
  assert.deepEqual(reframeAt(pan, 3), { x: 50, y: 50 })
  assert.equal(reframeAt(pan, 6).x, 85)
})

test('framing is per occurrence and remains aligned through edits, retiming, preview slices and moves', () => {
  const original = p()
  const framed = editProject(original, [{ kind: 'reframe', clip: 1, frame: pan }])
  const clips = checkProject(framed).clips
  assert.equal(clips.length, 2)
  assert.deepEqual(clips[0].reframe, pan)
  assert(!clips[1].reframe)
  assert.equal(framed.ratio, '16:9')
  assert.equal(original.operations.length, 0)
  const vertical = delivery(framed, 'shorts').project
  assert.equal(vertical.ratio, '9:16')
  assert.throws(() => toRecipe(vertical), /构图|合成/)
  assert.equal(JSON.parse(serialize(vertical)).version, 9)
  const saved = { ...original, versions: [{ id: 'a', name: '竖版', ...editSnapshot(vertical) }] }
  assert.equal(JSON.parse(serialize(saved)).version, 9)
  assert.equal(JSON.parse(serialize(original)).version, 2)
  const retimed = editProject(framed, [
    { kind: 'speed', start: 0, end: 4, value: 2 },
    { kind: 'split', start: 2 },
  ])
  const t = checkProject(retimed)
  assert.equal(t.clips[1].in, 3)
  assert.equal(t.clips[1].start, 1)
  assert.equal(clipReframe(t.clips[1])!.keys![0].x, 50)
  assert.equal(clipReframe(t.clips[0])!.keys!.at(-1)!.x, 50)
  const middle = sliceTimeline(t, 15, 45, 30)
  assert.equal(reframeAt(middle.clips[0].reframe!, middle.clips[0].in).x, 32.5)
  const moved = moveClip(framed, 0, 2)!.project
  assert.deepEqual(
    checkProject(moved).clips.map((c) => c.reframe),
    [undefined, pan],
  )
  const copied = pasteSelection(framed, copySelection(framed, { clips: [0], ids: [] }), 8).project
  assert.deepEqual(
    checkProject(copied).clips.map((c) => c.reframe),
    [pan, undefined, pan],
  )
})

test('splitting and replacing one shot leaves both neighboring intervals editable and permits reset', () => {
  const framed = editProject(p(), [
    { kind: 'reframe', clip: 1, frame: pan },
    { kind: 'split', start: 1 },
    { kind: 'split', start: 3 },
  ])
  const changed = editProject(framed, [{ kind: 'reframe', clip: 2, frame: { x: 77, y: 50 }, portrait: true }])
  assert.equal(changed.ratio, '9:16')
  const t = checkProject(changed)
  assert.deepEqual(
    t.clips.map((c) => c.reframe),
    [pan, { x: 77, y: 50 }, pan, undefined],
  )
  assert.equal(new Set(changed.operations.map((o) => o.id)).size, changed.operations.length)
  const reset = editProject(changed, [{ kind: 'reframe', clip: 2, frame: null }])
  assert.deepEqual(
    checkProject(reset).clips.map((c) => c.reframe),
    [pan, undefined, pan, undefined],
  )
  assert.deepEqual(
    checkProject(framed).clips.map((c) => c.reframe),
    [pan, pan, pan, undefined],
  )
  assert.throws(
    () => editProject({ ...framed, trackLocks: ['video'] }, [{ kind: 'reframe', clip: 1, frame: null }]),
    /锁定/,
  )
})
test('reframe storage and steps reject malformed or out-of-range poses atomically', () => {
  const project = p(),
    c = checkProject(project).clips[0]
  for (const bad of [
    null,
    {},
    [],
    { x: 100, y: -1 },
    { x: 101, y: 50 },
    { x: 50, y: NaN },
    { ...pan, keys: [] },
    { ...pan, keys: [key(1, 20), key(1, 40)] },
    { ...pan, keys: [{ ...key(1, 55), auto: 2 }] },
    { ...pan, keys: [key(1, Infinity)] },
    { ...pan, keys: Array.from({ length: 65 }, (_, i) => key(i, 80)) },
  ]) {
    assert.throws(() => validateReframe(bad as Reframe))
  }
  assert.throws(() => setClipReframe(project, c, { ...pan, keys: [key(0, 20)] }), /超出/)
  assert.throws(() =>
    editProject(project, [
      { kind: 'reframe', clip: 1, frame: pan },
      { kind: 'reframe', clip: 0, frame: pan },
    ]),
  )
  assert.throws(() => editProject(project, [{ kind: 'reframe', clip: 1, frame: pan, portrait: 1 }]))
  assert.throws(() => editProject(project, [{ kind: 'reframe', clip: 2 }]))
  assert.throws(() =>
    checkProject({
      ...project,
      operations: [{ id: 'x', kind: 'cut', status: 'applied', start: 0, end: 1, reframe: pan }],
    }),
  )
  assert.deepEqual(project.operations, [])
})

test('a selected range bounds both the source request and the edit through speed and file offsets', () => {
  const project = editProject(p(), [
    { kind: 'speed', start: 4, end: 8, value: 2 },
    { kind: 'motion', start: 4, end: 8, value: 1.2 },
  ])
  const second = checkProject(project).clips[1]
  const window = reframeRange(second, [4.5, 5.5])
  assert.deepEqual([window.in, window.out, window.sourceStart, window.sourceEnd], [2, 4, 5, 7])
  assert.deepEqual(window.motionRange, { start: 4, end: 6 })
  assert.throws(() => reframeRange(second, [3.9, 5]), /片段/)
  assert.throws(() => reframeRange(second, [4, 6.1]), /片段/)
  const operations = setClipReframe(project, window, { x: 30, y: 50 })
  const after = checkProject({ ...project, operations })
  assert.deepEqual(
    after.clips.filter((c) => c.reframe).map((c) => [c.start, c.end]),
    [[4.5, 5.5]],
  )
})
