import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { copySelection, pasteAttributes } from '../src/core/clipboard'
import { blank, checkProject, editSnapshot, serialize } from '../src/core/document'
import { appendEdit, openHistory, restoreEdit } from '../src/core/editorHistory'
import { effectDraft } from '../src/core/effects'
import { readGrade } from '../src/core/grade'
import { gradeFrames, gradeOperations, gradeRanges, gradeTargets } from '../src/core/gradeEdit'
import { priorSteps } from '../src/core/history'
import type { Project } from '../src/core/types'
import { openProject } from '../src/desktop/openProject'
import { projectText } from '../src/desktop/projectStore'

function movie(): Project {
  return {
    ...blank(),
    fps: 29.97,
    assets: [
      {
        id: 'a',
        kind: 'video',
        name: 'veo_sea.mp4',
        path: resolve('samples/veo_sea.mp4'),
        url: '',
        width: 640,
        height: 360,
        duration: 8,
        hasAudio: true,
        fps: 30,
      },
    ],
    sequence: ['a'],
    operations: [
      { id: 'cut', kind: 'cut', start: 1, end: 3, status: 'applied' },
      { id: 'fast', kind: 'speed', start: 3, end: 5, status: 'applied', value: 2 },
    ],
  }
}

test('source intervals survive cuts and speed changes while sampling uses visible NTSC frames', () => {
  const p = movie()
  p.assets[0].duration = 8.01
  const t = checkProject(p)
  const indices = [2, 0, 1]
  const ranges = gradeRanges(t, indices)
  assert.deepEqual(indices, [2, 0, 1])
  assert.deepEqual(ranges, [
    { start: 0, end: 1 },
    { start: 3, end: 5 },
    { start: 5, end: 8.01 },
  ])
  const fps = 30000 / 1001
  assert.deepEqual(gradeFrames(t, ranges[1]), { first: 30, last: 59, middle: 44, fps })
  // The off-grid tail rounds to 150 frames. An extra sample at 5.005s would be outside the export.
  assert.deepEqual(gradeFrames(t, ranges[2]), { first: 60, last: 149, middle: 104, fps })
  assert.deepEqual(gradeFrames(t, { start: 3.06, end: 3.08 }), { first: 31, last: 31, middle: 31, fps })
  assert.throws(() => gradeFrames(t, { start: 3.01, end: 3.02 }), /帧/)
  assert.throws(() => gradeFrames(t, { start: 1, end: 3 }), /帧/)
  const transition = effectDraft('transition', p, 0, 8.01)
  transition.params!.duration = 0.2
  const dissolve = checkProject({ ...p, operations: [...p.operations, transition] })
  assert.equal(gradeFrames(dissolve, ranges[0]).last, 29)
  assert.equal(gradeFrames(dissolve, ranges[1]).first, 24)
  assert.throws(() => gradeFrames(dissolve, { start: 1, end: 3 }), /帧/)
})

test('locked tracks, invalid clip selections and invalid batches fail without changing the edit', () => {
  const p = movie()
  const before = structuredClone(p)
  const t = checkProject(p)
  for (const invalid of [[], [1, 1], [-1], [1.5], [3]]) assert.throws(() => gradeRanges(t, invalid))
  for (const [start, end] of [
    [NaN, 1],
    [1, NaN],
    [0, Infinity],
    [-0.1, 1],
    [5, 8.01],
    [3, 3],
    [5, 3],
  ]) {
    assert.throws(() => gradeFrames(t, { start, end }), /有效的调色范围/)
  }
  const ranges = gradeRanges(t, [0, 1])
  assert.throws(() => gradeTargets({ ...p, trackLocks: ['effect'] }, t, ranges), /锁定/)
  assert.throws(() => gradeTargets(p, t, []))
  const targets = gradeTargets({ ...p, trackLocks: ['video'] }, t, ranges)
  assert.throws(() => gradeOperations(p, targets, [{ temperature: 5 }]), /数量/)
  assert.throws(() => gradeOperations(p, [targets[0], targets[0]], null), /重复/)
  assert.throws(() => gradeOperations(p, targets, [{ temperature: 5 }, { redHue: 61 }]))
  assert.deepEqual(p, before)
})

test('a batch replaces only the latest matching corrections, adds before pending steps and undoes as one edit', () => {
  const p = movie()
  const older = effectDraft('grade', p, 3, 5)
  const color = effectDraft('color', p, 0, 8)
  const latest = effectDraft('grade', p, 3, 5)
  const hidden = effectDraft('grade', p, 3, 5)
  hidden.status = 'disabled'
  const suggestion = effectDraft('grade', p, 5, 8)
  suggestion.status = 'pending'
  p.operations.push(older, color, latest, hidden, suggestion)
  const before = structuredClone(p)
  const initial = openHistory(p, '剪辑')
  const targets = gradeTargets(p, initial.edited, gradeRanges(initial.edited, [1, 2]))
  assert.equal(targets[0].existing, latest)
  assert.equal(targets[1].existing, undefined)
  const [warm, cold] = [readGrade({ temperature: 32 }), readGrade({ temperature: -23 })]
  const operations = gradeOperations(p, targets, [warm, cold])
  assert.deepEqual(
    operations.map((o) => o.id),
    ['cut', 'fast', older.id, color.id, latest.id, hidden.id, targets[1].id, suggestion.id],
  )
  assert.deepEqual(operations[4], { ...latest, params: warm })
  assert.deepEqual(operations[6], {
    id: targets[1].id,
    kind: 'effect',
    effect: 'grade',
    status: 'applied',
    start: 5,
    end: 8,
    params: cold,
  })
  const edit = appendEdit(initial, { operations }, '批量调色')
  assert.deepEqual(
    edit.edited.effects!.slice(-2).map((o) => [o.start, o.end, o.params?.temperature]),
    [
      [1, 2, 32],
      [2, 5, -23],
    ],
  )
  const graded = edit.history.at(-1)!.project
  const selection = gradeTargets(graded, edit.edited, gradeRanges(edit.edited, [1, 2]))
  const remaining = gradeOperations(graded, selection, null)
  assert.deepEqual(remaining, [...before.operations.slice(0, 2), older, color, hidden, suggestion])
  const removed = appendEdit(edit, { operations: remaining }, '移除调色')
  const undo = restoreEdit(removed, 1)!
  assert.deepEqual(undo.edited, edit.edited)
  assert.deepEqual(restoreEdit(undo, 0)!.edited, initial.edited)
  assert.deepEqual(restoreEdit(undo, 2)!.edited, removed.edited)
  assert.deepEqual(p, before)
})

test('explicit previews can enable a disabled or pending grade without changing its saved status', () => {
  for (const status of ['disabled', 'pending'] as const) {
    const p = movie()
    const existing = effectDraft('grade', p, 0, 1)
    existing.status = status
    p.operations.push(existing)
    const t = checkProject(p)
    const ranges = gradeRanges(t, [0])
    assert.throws(() => gradeTargets(p, t, ranges, { ...existing }))
    assert.throws(() => gradeTargets(p, t, ranges, p.operations[0]))
    assert.throws(() => gradeTargets(p, t, gradeRanges(t, [0, 1]), existing))
    assert.throws(() => gradeTargets(p, t, [{ start: 0.1, end: 1 }], existing), /已改变/)
    assert.throws(() => gradeTargets(p, t, [{ start: 0, end: 0.9 }], existing), /已改变/)
    const targets = gradeTargets(p, t, ranges, existing)
    const preview = gradeOperations(p, targets, [{ blue50: 44 }], true)
    assert.equal(checkProject({ ...p, operations: preview }).effects![0].params!.blue50, 44)
    const saved = gradeOperations(p, targets, [{ blue50: 44 }])
    assert.deepEqual(saved.at(-1), { ...existing, params: readGrade({ blue50: 44 }) })
    assert.equal(existing.status, status)
    assert.equal(existing.params!.blue50, 50)
  }
})

test('color attribute paste scales a partial grade to a faster shot and preserves other effects and tails', () => {
  const p = movie()
  const source = effectDraft('grade', p, 0.25, 0.75)
  source.params = readGrade({ cyanSat: 21, master75: 80 })
  const old = effectDraft('grade', p, 3, 8)
  old.params!.cyanSat = -40
  const blur = effectDraft('blur', p, 3, 5)
  p.operations.push(source, old, blur)
  const data = copySelection(p, { clips: [0], ids: [] })
  const target = { clips: [1], ids: [] }
  assert.throws(() => pasteAttributes({ ...p, trackLocks: ['effect'] }, data, target, ['color']), /锁定/)
  const result = pasteAttributes(p, data, target, ['color'])
  const grades = result.operations.filter((o) => o.effect === 'grade')
  assert.deepEqual(
    grades.map((o) => [o.start, o.end, o.params!.cyanSat]),
    [
      [0.25, 0.75, 21],
      [5, 8, -40],
      [3.5, 4.5, 21],
    ],
  )
  assert.deepEqual(grades[2].params, source.params)
  assert.notEqual(grades[2].params, source.params)
  assert.notEqual(grades[2].id, source.id)
  assert.deepEqual(
    result.operations.find((o) => o.id === blur.id),
    blur,
  )
  const copy = checkProject(result).effects!.find((o) => o.id === grades[2].id)!
  assert.deepEqual([copy.start, copy.end], [1.25, 1.75])
})

test('only documents containing a grade in the main edit, a variant or a saved undo step require v11', async (ctx) => {
  const p = movie()
  const grade = effectDraft('grade', p, 3, 5)
  grade.params = readGrade({ redHue: 23, greenLight: -15, blue50: 72, mix: 54 })
  const graded = { ...p, operations: [...p.operations, grade] }
  const variant = { ...editSnapshot(graded), name: '调色', id: 'v' }
  const withVariant = { ...p, versions: [variant] }
  const cleared = { ...p, revision: 1 }
  const undo = priorSteps([
    { project: graded, action: '调色' },
    { project: cleared, action: '移除调色' },
  ])
  const undoOnly = projectText(cleared, undo)
  assert.equal(JSON.parse(serialize(p)).version, 5)
  for (const text of [serialize(graded), serialize(withVariant), undoOnly])
    assert.equal(JSON.parse(text).version, 11)
  assert.equal(JSON.parse(serialize({ ...p, operations: [{ ...grade, status: 'disabled' }] })).version, 11)

  const dir = await mkdtemp(join(tmpdir(), 'cutflow-grade-'))
  ctx.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'sample.cutflow')
  const open = async (text: string) => {
    await writeFile(file, text)
    return openProject(
      file,
      { ingest: async () => p.assets },
      async () => assert.fail('missing media'),
      new AbortController().signal,
    )
  }
  const active = await open(serialize(graded))
  assert.equal(active!.project.version, 1)
  assert.deepEqual(active!.project.operations.at(-1), grade)
  assert.deepEqual((await open(serialize(withVariant)))!.project.versions![0].operations.at(-1), grade)
  assert.deepEqual((await open(undoOnly))!.history[0].project.operations.at(-1), grade)
  const invalid = { ...grade, params: { ...grade.params, redHue: 61 } }
  await assert.rejects(open(serialize({ ...p, operations: [invalid] })))
})
