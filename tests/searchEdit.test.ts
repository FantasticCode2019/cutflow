import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { appendEdit, openHistory, restoreEdit } from '../src/core/editorHistory'
import { effectDraft } from '../src/core/effects'
import { insertSearchResults } from '../src/core/searchEdit'
import { captionOps } from '../src/core/transcript'
import type { Asset, Project } from '../src/core/types'

function video(id: string): Asset {
  return {
    id,
    name: id,
    path: id,
    url: '',
    kind: 'video',
    duration: 12,
    width: 1280,
    height: 720,
    hasAudio: true,
    fps: 30,
  }
}

function project(): Project {
  const transcript = [
    {
      id: 'speech',
      text: '原片台词',
      speaker: '主持人',
      start: 5,
      end: 6,
      words: [{ start: 0, end: 1, text: '原片台词' }],
    },
  ]
  return {
    ...blank(),
    assets: [video('a'), video('b'), video('c')],
    sequence: ['a'],
    ranges: [{ in: 2, out: 10 }],
    transcript,
    operations: [
      { kind: 'cut', id: 'trim', status: 'applied', start: 0, end: 2 },
      { kind: 'speed', id: 'speed', status: 'applied', start: 2, end: 8, value: 2 },
      ...captionOps(transcript),
    ],
  }
}
const hit = (assetId: string, start: number, end: number) => ({ assetId, start, end })

test('selections can start an empty main track in the reviewed order, then undo or redo together', () => {
  const p = { ...blank(), assets: [video('a'), video('b')] }
  const state = openHistory(p, '打开')
  const selection = [hit('b', 6, 8), hit('a', 2, 3), hit('b', 1, 1.5)]
  const result = insertSearchResults(p, state.edited, selection)
  assert.equal(result.time, 0)
  assert.equal(result.splitText, false)
  assert.deepEqual(result.project.sequence, ['b', 'a', 'b'])
  assert.deepEqual(result.project.ranges, [
    { in: 6, out: 8 },
    { in: 2, out: 3 },
    { in: 1, out: 1.5 },
  ])
  const after = appendEdit(state, result.project, '加入原片')
  assert.equal(after.history.length, 2)
  assert.equal(after.edited.duration, 3.5)
  const before = restoreEdit(after, 0)!
  assert.deepEqual(before.edited, state.edited)
  assert.deepEqual(restoreEdit(before, 1)!.edited, after.edited)
  assert.deepEqual(p.sequence, [])
})

test('insertion maps the playhead through a trim and speed change, preserving subtitle links and words', () => {
  const p = project()
  const before = structuredClone(p)
  const timeline = checkProject(p)
  assert.equal(timeline.duration, 3)
  // Output 1s is at 4s in the uncut sequence and 6s in the first file.
  const result = insertSearchResults(p, timeline, [hit('c', 7, 9), hit('b', 4, 5)], 1)
  const after = checkProject(result.project)
  assert.equal(result.time, 1)
  assert.equal(result.splitText, false)
  assert.equal(after.duration, 6)
  assert.deepEqual(
    after.clips.map((c) => [c.assetId, c.in, c.out, c.start, c.end, c.speed]),
    [
      ['a', 4, 6, 0, 1, 2],
      ['c', 7, 9, 1, 3, 1],
      ['b', 4, 5, 3, 4, 1],
      ['a', 6, 10, 4, 6, 2],
    ],
  )
  assert.deepEqual(result.project.transcript, [{ ...p.transcript![0], start: 8, end: 9 }])
  assert.equal(result.project.operations.find((o) => o.kind === 'caption')?.cueId, 'speech')
  assert.deepEqual(
    after.captions.map((c) => [c.start, c.end, c.text]),
    [[4.5, 5, '原片台词']],
  )
  assert.deepEqual(p, before)
})

test('append takes source media without copying or stretching existing speed and caption operations', () => {
  const p = project()
  const t = checkProject(p)
  const result = insertSearchResults(p, t, [hit('a', 0, 2), hit('a', 7, 8)])
  assert.equal(result.time, t.duration)
  assert.deepEqual(result.project.operations, p.operations)
  assert.deepEqual(result.project.transcript, p.transcript)
  const after = checkProject(result.project)
  assert.deepEqual(after.captions, t.captions)
  assert.deepEqual(
    after.clips.slice(-2).map((c) => [c.in, c.out, c.speed]),
    [
      [0, 2, 1],
      [7, 8, 1],
    ],
  )
})

test('inserting into a sentence splits its subtitle with the transcript and warns about the split', () => {
  const p = project()
  const result = insertSearchResults(p, checkProject(p), [hit('b', 4, 5)], 1.75)
  assert.equal(result.splitText, true)
  const cues = result.project.transcript!
  assert.deepEqual(
    cues.map((c) => [c.start, c.end, c.words]),
    [
      [5, 5.5, undefined],
      [6.5, 7, undefined],
    ],
  )
  assert.notEqual(cues[0].id, cues[1].id)
  assert.deepEqual(
    result.project.operations.filter((o) => o.kind === 'caption').map((o) => o.cueId),
    cues.map((c) => c.id),
  )
  assert.deepEqual(
    checkProject(result.project).captions.map((c) => [c.start, c.end]),
    [
      [1.5, 1.75],
      [2.75, 3],
    ],
  )
})

test('track locks reject direct and cascading changes, while safe appends leave locked captions alone', () => {
  const p = project()
  const selection = [hit('b', 3, 5)]
  for (const lock of ['video', 'sound', 'caption'] as const) {
    const locked = { ...p, trackLocks: [lock] }
    assert.throws(() => insertSearchResults(locked, checkProject(locked), selection, 1), /锁定/)
  }
  const locked: Project = { ...p, trackLocks: ['caption'] }
  const t = checkProject(locked)
  assert.deepEqual(checkProject(insertSearchResults(locked, t, selection).project).captions, t.captions)
})

test('invalid selections and insert locations fail without accepting a partial batch', () => {
  const p = project()
  p.assets.push(
    { ...video('offline'), offline: true },
    { ...video('pic'), still: true },
    { ...video('audio'), kind: 'audio' },
  )
  const before = structuredClone(p)
  const t = checkProject(p)
  const good = hit('a', 1, 2)
  assert.throws(() => insertSearchResults(p, t, []))
  for (const id of ['missing', 'offline', 'pic', 'audio'])
    assert.throws(() => insertSearchResults(p, t, [good, hit(id, 1, 2)]))
  for (const [start, end] of [
    [-1, 1],
    [1, 13],
    [3, 2],
    [1, 1],
    [NaN, 3],
    [1, Infinity],
  ])
    assert.throws(() => insertSearchResults(p, t, [good, hit('a', start, end)]))
  for (const at of [NaN, -1, Infinity, t.duration + 1])
    assert.throws(() => insertSearchResults(p, t, [good], at))
  assert.deepEqual(p, before)
  const dissolve = { ...blank(), assets: p.assets.slice(0, 3), sequence: ['a', 'b'] }
  dissolve.operations.push(effectDraft('transition', dissolve, 0, 24))
  const overlap = checkProject(dissolve)
  const { start, end } = overlap.transitions![0]
  assert.throws(() => insertSearchResults(dissolve, overlap, [good], (start + end) / 2), /交叠/)
})

test('each selected interval must contain at least one project frame, including NTSC and empty timelines', () => {
  for (const [fps, frame] of [
    [24, 1 / 24],
    [29.97, 1001 / 30000],
    [60, 1 / 60],
  ]) {
    const p = { ...blank(), fps, assets: [video('a')] }
    const t = checkProject(p)
    const single = hit('a', 3, 3 + frame)
    const short = hit('a', 1, 1 + frame - 0.00001)
    assert.throws(() => insertSearchResults(p, t, [short]))
    assert.throws(() => insertSearchResults(p, t, [hit('a', 0, 1), short]))
    const next = insertSearchResults(p, t, [single])
    assert.ok(Math.abs(checkProject(next.project).duration - frame) < 1e-8)
  }
})
