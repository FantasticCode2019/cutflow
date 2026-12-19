import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from '../src/core/document'
import { appendEdit, openHistory, remapPlayhead, restoreEdit } from '../src/core/editorHistory'
import { priorSteps } from '../src/core/history'
import { insertClip, moveClip } from '../src/core/rearrange'
import { compile } from '../src/core/timeline'
import type { Asset, Operation, Project } from '../src/core/types'

function movie(id: string): Asset {
  return {
    id,
    kind: 'video',
    path: id,
    url: '',
    name: id,
    width: 320,
    height: 180,
    hasAudio: true,
    duration: 6,
    fps: 30,
  }
}

function file(): Project {
  return { ...blank(), revision: 5, assets: [movie('a'), movie('b'), movie('c')], sequence: ['a', 'b'] }
}

function mapped(from: Project, time: number, to: Project) {
  return remapPlayhead(from, compile(from), time, to, compile(to))
}

test('assistant tasks belong to the open file only, never an undo row or a saved prior step', () => {
  const p = file()
  p.assistant = {
    turns: [{ id: 'turn', prompt: '识别字幕', reply: '正在准备转录', ids: [] }],
    task: { kind: 'script', language: 'zh' },
  }
  const first = openHistory(p, '打开')
  const second = appendEdit(first, { ...p, name: '改名' }, '改名')
  assert.equal(p.assistant.turns.length, 1)
  assert(second.history.every(({ project }) => !Object.hasOwn(project, 'assistant')))
  assert(priorSteps(second.history).every(({ edit }) => !Object.hasOwn(edit, 'assistant')))
  const other = openHistory(file(), '打开另一份工程')
  assert.notEqual(other, first)
  assert.equal(other.revision, first.revision)
  assert.equal(other.history.length, 1)
  assert.deepEqual(other.future, [])
})

test('history jumps, undo, redo and branching preserve revision order and earlier snapshots', () => {
  const open = openHistory(file(), '打开')
  const a = appendEdit(open, { name: 'a' }, 'a')
  const b = appendEdit(a, { name: 'b' }, 'b')
  const c = appendEdit(b, { name: 'c' }, 'c')
  const jump = restoreEdit(c, 1)!
  assert.deepEqual(
    jump.future.map((r) => r.action),
    ['b', 'c'],
  )
  const undo = restoreEdit(jump, 0)!
  assert.deepEqual(
    undo.future.map((r) => r.action),
    ['a', 'b', 'c'],
  )
  const redo = restoreEdit(undo, undo.history.length)!
  assert.equal(redo.history.at(-1)!.project, a.history.at(-1)!.project)
  assert.deepEqual(
    redo.future.map((r) => r.action),
    ['b', 'c'],
  )
  const branch = appendEdit(redo, { name: 'd' }, 'd')
  assert.equal(branch.revision, c.revision + 1)
  assert.equal(branch.history.at(-1)!.project.revision, c.revision + 1)
  assert.deepEqual(branch.future, [])
  assert.equal(restoreEdit(branch, branch.history.length), undefined)
  assert.equal(restoreEdit(branch, -1), undefined)
  assert.deepEqual(
    c.history.map((r) => r.action),
    ['打开', 'a', 'b', 'c'],
  )
})

test('failed edits leave the compiled snapshot intact and only the most recent 80 rows are retained', () => {
  let state = openHistory(file(), '打开')
  for (let i = 0; i < 85; i++) state = appendEdit(state, { name: String(i) }, String(i))
  assert.equal(state.history.length, 80)
  assert.equal(state.history[0].action, '5')
  assert.throws(() => appendEdit(state, { sequence: ['missing'] }, '错误'), /不存在/)
  assert.equal(state.history.at(-1)!.action, '84')
  assert.equal(state.edited.duration, 12)
  assert.equal(state.revision, 90)
})

test('undo and redo of a rearrangement follow the source frame on a retimed clip', () => {
  const p = file()
  p.operations = [{ kind: 'speed', status: 'applied', id: 'fast', start: 6, end: 12, value: 2 }]
  const opened = openHistory(p, '打开')
  const moved = moveClip(p, 1, 0)!
  const changed = appendEdit(opened, moved.project, '移动')
  const undo = restoreEdit(changed, 0)!
  const redo = restoreEdit(undo, undo.history.length)!
  assert.equal(remapPlayhead(moved.project, changed.edited, 1, p, undo.edited), 7)
  assert.equal(remapPlayhead(p, undo.edited, 7, moved.project, redo.edited), 1)
  assert.equal(mapped(p, 6, moved.project), 0)
  assert.equal(mapped(p, 9, moved.project), 3)
  assert.equal(mapped(moved.project, 4, p), 1)
})

test('split source ranges and repeated occurrences preserve the correct file-local position', () => {
  const p = file()
  const inserted = insertClip(p, 'c', { time: 2 }).project
  assert.equal(mapped(p, 2, inserted), 8)
  assert.equal(mapped(inserted, 9, p), 3)
  assert.equal(mapped(p, 11, inserted), 17)
  assert.equal(mapped(inserted, 4, p), 4)
  const repeated = {
    ...p,
    sequence: ['a', 'b', 'a'],
    ranges: [
      { in: 0, out: 2 },
      { in: 0, out: 6 },
      { in: 1, out: 5 },
    ],
  }
  assert.equal(mapped(repeated, 8.5, structuredClone(repeated)), 8.5)
  assert.equal(mapped(repeated, 1.5, structuredClone(repeated)), 1.5)
  assert.equal(mapped(blank(), 0, repeated), 0)
  assert.equal(mapped(repeated, 1.5, blank()), 0)
})

test('ordinary changes map to the next visible boundary when a cut removes the playhead', () => {
  const p = file()
  const cut: Operation = { id: 'cut', kind: 'cut', start: 2, end: 5, status: 'applied' }
  const trimmed = { ...p, operations: [cut] }
  assert.equal(mapped(p, 3, trimmed), 2)
  assert.equal(mapped(trimmed, 2, p), 5)
  assert.equal(mapped(p, 7, trimmed), 4)
})
