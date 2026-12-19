import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, checkProject, serialize } from '../src/core/document'
import { appendEdit, openHistory, restoreEdit } from '../src/core/editorHistory'
import { newLayer } from '../src/core/layerEditing'
import { changeEdge } from '../src/core/extendTrim'
import { emptySelection, moveSelection, toggleSelection } from '../src/core/groupEditing'
import { moveClips } from '../src/core/rearrange'
import { checkTrackLocks, layerTrack, type TrackId } from '../src/core/trackLocks'
import { compile } from '../src/core/timeline'
import { detachAudio } from '../src/core/detach'
import type { Asset, Operation, Project } from '../src/core/types'

function asset(id: string): Asset {
  return {
    id,
    name: id,
    path: id,
    url: '',
    kind: ['rec', 'music'].includes(id) ? 'audio' : 'video',
    hasAudio: true,
    width: 640,
    height: 360,
    fps: 30,
    duration: 8,
  }
}
function project(): Project {
  return {
    ...blank(),
    assets: ['a', 'b', 'c', 'd', 'rec', 'music'].map(asset),
    sequence: ['a', 'b', 'c', 'd'],
    ranges: Array.from({ length: 4 }, () => ({ in: 2, out: 6 })),
  }
}
function op(kind: Operation['kind'], start: number, end: number, extra: Partial<Operation> = {}): Operation {
  return { id: crypto.randomUUID(), kind, status: 'applied', start, end, ...extra }
}
function annotated() {
  const p = project()
  const overlay = newLayer(compile(p), p.assets[1], 1, 2)
  overlay.id = 'layer'
  overlay.layer.keys = [
    { time: 0, x: 40, y: 50 },
    { time: 1, x: 20, y: 80 },
  ]
  p.transcript = [{ id: 'text', start: 0.5, end: 1.5, text: '原文' }]
  p.operations = [
    op('caption', 0.5, 1.5, { text: '原文', id: 'caption', cueId: 'text' }),
    op('music', 1, 3, { id: 'music', assetId: 'music', mediaOffset: 1 }),
    overlay,
  ]
  const t = compile(p)
  p.operations.push(...detachAudio(p, t, t.clips[0], p.assets[4]))
  return p
}
test('nonadjacent main segments move as one edit with linked sound, keyframes, caption and transcript', () => {
  const p = annotated()
  const original = serialize(p)
  let selection = emptySelection
  for (const value of [2, 0, 'layer', 'caption', p.operations.at(-1)!.id, 'music'])
    selection = toggleSelection(selection, value)
  assert.deepEqual(selection.clips, [0, 2])
  const move = moveSelection(p, selection, { before: 4 })!
  assert.deepEqual(move.project.sequence, ['b', 'd', 'a', 'c'])
  assert.equal(move.time, 8)
  const old = openHistory(p, '初始')
  const history = appendEdit(old, move.project, '移动')
  assert.equal(history.history.length, 2)
  const t = history.edited
  assert.equal(t.captions[0].start, 8.5)
  assert.equal(t.overlays![0].start, 9)
  assert.deepEqual(t.overlays![0].layer?.keys, p.operations[2].layer?.keys)
  assert.equal(t.music.find((m) => m.detached)!.mediaOffset, 2)
  assert.equal(t.music.find((m) => m.detached)!.start, 8)
  assert.equal(t.clips[2].volume, 0)
  assert.equal(move.project.transcript![0].start, 8.5)
  assert.equal(
    move.project.transcript![0].id,
    move.project.operations.find((o) => o.kind === 'caption')!.cueId,
  )
  const undo = restoreEdit(history, 0)!
  assert.equal(serialize(undo.history[0].project), original)
  assert.deepEqual(restoreEdit(undo, 1)!.edited, t)
  assert.equal(serialize(p), original)
})

test('bulk reordering respects original gaps, contiguous text, hidden cuts and duplicate sources', () => {
  const p = project()
  p.sequence = ['a', 'a', 'b', 'c']
  p.operations = [op('cut', 1, 2), op('caption', 7, 9, { text: '跨两段' })]
  const positions = (p: Project) =>
    compile(p)
      .clips.map((c) => [c.assetId, c.in, c.out].join('-'))
      .sort()
  const before = positions(p)
  const n = compile(p).clips.length
  for (let mask = 1; mask < 1 << n; mask++) {
    const indices = Array.from({ length: n }, (_, i) => i).filter((i) => mask & (1 << i))
    for (let dest = 0; dest <= n; dest++) {
      const result = moveClips(p, indices, dest)
      if (!result) continue
      assert.deepEqual(positions(result.project), before)
      assert.equal(compile(result.project).sourceDuration, 16)
    }
  }
  const moved = moveClips(p, [2, 3], 0)!
  assert.equal(moved.splitText, false)
  assert.equal(compile(moved.project).captions[0].start, 3)
  assert.equal(moveClips(p, [1, 2], 2), null)
  assert.throws(() => moveClips(p, [1, 7], 3), /有效/)
})
test('cross-track moves preserve presentation lengths across retiming, linking captions and retaining media offsets', () => {
  const p = annotated()
  p.operations.push(op('speed', 4, 12, { value: 2 }))
  const before = serialize(p)
  const selection = { clips: [], ids: ['caption', 'layer', 'music'] }
  const moved = moveSelection(p, selection, { seconds: 4 })!
  const after = checkProject(moved.project)
  assert.equal(after.captions[0].start, 4.5)
  assert.equal(after.captions[0].end, 5.5)
  assert.equal(moved.project.transcript![0].start, 5)
  assert.equal(moved.project.transcript![0].end, 7)
  assert.equal(after.overlays![0].start, 5)
  assert.equal(after.overlays![0].end, 6)
  assert.deepEqual(after.overlays![0].layer, p.operations[2].layer)
  assert.equal(after.music.find((c) => !c.detached)?.mediaOffset, 1)
  assert.equal(after.music.find((c) => c.detached)?.start, 0)
  assert.throws(() => moveSelection(p, selection, { seconds: -1 }), /超出/)
  assert.throws(() => moveSelection(p, { clips: [], ids: [p.operations[4].id] }, { seconds: 1 }), /分离音频/)
  assert.equal(serialize(p), before)
})

test('independent selections can accompany shifted shots and conflicts abort the whole group', () => {
  const p = annotated()
  const result = moveSelection(p, { clips: [1], ids: ['caption', 'layer'] }, { before: 3 })!
  assert.equal(compile(result.project).captions[0].start, 4.5)
  assert.equal(compile(result.project).overlays![0].start, 5)
  assert.equal(result.project.transcript![0].start, 4.5)
  p.operations.push(newLayer(compile(p), p.assets[2], 5, 6))
  const initial = serialize(p)
  assert.throws(() => moveSelection(p, { clips: [], ids: ['caption', 'layer'] }, { seconds: 4 }), /叠加|重叠/)
  assert.equal(serialize(p), initial)
})

test('track locks reject direct and ripple edits, incoming moves and undo, without freezing unrelated tracks', () => {
  const p = annotated()
  const locked = (id: TrackId, next: Project) =>
    checkTrackLocks(new Set([id]), p, compile(p), next, compile(next))
  const moved = moveClips(p, [0], 4)!.project
  for (const id of ['caption', 'music', 'video', 'sound', 'recording', layerTrack(1)] as TrackId[])
    assert.throws(() => locked(id, moved), /锁定/)
  assert.throws(() => checkTrackLocks(new Set(['recording']), moved, compile(moved), p, compile(p)), /锁定/)
  const gain = { ...p, operations: [...p.operations, op('volume', 5, 6, { value: 0.5 })] }
  locked('video', gain)
  assert.throws(() => locked('sound', gain), /原声/)
  const layer = p.operations[2]
  const changed = {
    ...p,
    operations: p.operations.map((o) => (o === layer ? { ...o, layer: { ...o.layer!, track: 2 } } : o)),
  }
  for (const id of [layerTrack(1), layerTrack(2)]) assert.throws(() => locked(id, changed), /锁定/)
  locked('caption', changed)
  const cropped = { ...p, operations: [...p.operations, op('cut', 0, 0.25)] }
  assert.throws(() => locked('caption', cropped), /锁定/)
  const color = op('effect', 0, 1, { effect: 'color', params: { brightness: 0, contrast: 1, saturation: 1 } })
  assert.throws(() => locked('effect', { ...p, operations: [...p.operations, color] }), /锁定/)
})

test('outward trim restores overlapping cuts in a single occurrence at their actual hidden speeds', () => {
  const p = project()
  p.operations = [
    op('cut', 0, 2),
    op('cut', 0.5, 2.5),
    op('speed', 0, 2, { value: 2 }),
    op('cut', 0, 1, { status: 'disabled' }),
  ]
  const original = serialize(p)
  const change = changeEdge(p, { index: 0, edge: 'start', delta: -1, roll: false })
  const after = checkProject(change.project)
  assert.equal(after.clips[0].in, 3)
  assert.equal(after.clips[0].speed, 2)
  assert.equal(after.duration, compile(p).duration + 1)
  assert.equal(change.project.operations.at(-1)?.status, 'disabled')
  assert.throws(() => changeEdge(p, { index: 0, edge: 'start', delta: -8, roll: false }), /原片/)
  assert.equal(serialize(p), original)
})

test('extending a ranged source preserves following edits and retimed paired audio', () => {
  const p = annotated()
  p.operations.push(op('speed', 0, 4, { value: 2 }))
  const earlier = changeEdge(p, { index: 0, edge: 'start', delta: -0.5, roll: false }).project
  const later = changeEdge(earlier, { index: 0, edge: 'end', delta: 0.5, roll: false }).project
  const t = checkProject(later)
  assert.deepEqual(later.ranges![0], { in: 1, out: 7 })
  assert.equal(t.duration, 15)
  assert.equal(t.clips[0].volume, 0)
  assert.equal(t.music.find((m) => m.detached)?.mediaOffset, 1)
  assert.equal(t.music.find((m) => m.detached)?.end, 3)
  assert.equal(t.captions[0].start, 0.75)
  assert.equal(t.overlays![0].start, 1)
  assert.deepEqual(t.overlays![0].layer, p.operations[2].layer)
})

test('rolling a cut works in both directions, preserves total length and keeps attached audio aligned', () => {
  const p = annotated()
  const next = changeEdge(p, { index: 0, edge: 'end', delta: 1, roll: true }).project
  const t = checkProject(next)
  assert.deepEqual(
    t.clips.map((c) => [c.assetId, c.in, c.out]),
    [
      ['a', 2, 7],
      ['b', 3, 6],
      ['c', 2, 6],
      ['d', 2, 6],
    ],
  )
  assert.equal(t.duration, 16)
  assert.equal(t.music.find((m) => m.detached)?.end, 5)
  const back = checkProject(changeEdge(next, { index: 1, edge: 'start', delta: -1.5, roll: true }).project)
  assert.equal(back.clips[0].out, 5.5)
  assert.equal(back.clips[1].in, 1.5)
  assert.equal(back.music.find((m) => m.detached)?.end, 3.5)
  assert.equal(back.duration, 16)
  assert.throws(() => changeEdge(p, { index: 0, edge: 'end', delta: 3, roll: true }), /原片/)
  assert.throws(() => changeEdge(p, { index: 0, edge: 'end', delta: 4, roll: true }), /各留一帧/)
})
test('rolling a split or structural cut on a continuous recording never repeats source frames', () => {
  const p = project()
  p.operations = [op('split', 1.5, 1.5)]
  const t = checkProject(changeEdge(p, { index: 1, edge: 'start', delta: 0.5, roll: true }).project)
  assert.deepEqual([t.clips[0].out, t.clips[1].in, t.duration], [4, 4, 16])
  p.sequence = ['a', 'a']
  p.ranges = [
    { in: 0, out: 4 },
    { in: 4, out: 8 },
  ]
  p.operations = []
  const moved = changeEdge(p, { index: 0, edge: 'end', delta: -0.5, roll: true })
  assert.deepEqual(moved.project.ranges, [
    { in: 0, out: 3.5 },
    { in: 3.5, out: 8 },
  ])
  p.operations = [op('effect', 0, 8, { effect: 'transition', params: { style: 'fade', duration: 0.4 } })]
  assert.throws(() => changeEdge(p, { index: 0, edge: 'end', delta: 1, roll: true }), /转场/)
})
