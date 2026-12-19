import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, checkProject, serialize } from '../src/core/document'
import { selectLines, withTranscript } from '../src/core/scriptEdits'
import { captionOps } from '../src/core/transcript'
import type { Asset, Cue, Operation, Project, Variant } from '../src/core/types'

const source: Asset = {
  id: 'video',
  kind: 'video',
  name: 'source.mp4',
  path: '/local/source.mp4',
  duration: 12,
  width: 1280,
  height: 720,
  hasAudio: true,
  fps: 30,
  url: 'cutmedia://local/video',
}
const song: Asset = { ...source, id: 'song', kind: 'audio', name: 'track.wav', path: '/local/track.wav' }
const cue = (id: string, start: number, end: number): Cue => ({ id, start, end, text: '语句 ' + id })
const manual: Operation = {
  id: 'manual',
  kind: 'caption',
  start: 0,
  end: 1,
  text: '手写标题',
  status: 'applied',
}
const prior: Operation[] = [
  { id: 'old-cut', kind: 'cut', start: 2, end: 4, status: 'applied', cueId: 'old' },
  { id: 'rate', kind: 'speed', start: 4, end: 8, value: 2, status: 'applied' },
]
function project(extra: Partial<Project> = {}): Project {
  return { ...blank(), assets: [source, song], sequence: [source.id], operations: [...prior], ...extra }
}

test('replacing a transcript keeps manual edits, old sentence cuts and saved variants intact', () => {
  const old = [cue('old', 2, 4), cue('earlier', 5, 6)]
  const generated = captionOps(old)
  generated[1].status = 'disabled'
  const retained: Operation[] = [
    manual,
    ...prior,
    { id: 'music', kind: 'music', assetId: song.id, start: 0, end: 12, status: 'applied' },
    { id: 'queued', kind: 'zoom', value: 1.2, start: 9, end: 10, status: 'pending' },
  ]
  const p = project({
    transcript: old,
    operations: [...generated, ...retained],
    versions: [
      {
        id: 'v1',
        name: '初稿',
        sequence: [source.id],
        operations: generated,
        transcript: old,
        ratio: '9:16',
      },
    ],
  })
  const initial = structuredClone(p)
  // The new cue ends after the eight-second preview but inside the source.
  const replacement = [cue('new', 9, 12)]
  const next = { ...p, ...withTranscript(p, replacement) }
  assert.deepEqual(p, initial)
  assert.deepEqual(next.versions, initial.versions)
  assert.deepEqual(next.transcript, replacement)
  assert.deepEqual(next.operations.slice(0, -1), retained)
  const { id, ...op } = next.operations.at(-1)!
  assert.ok(id && !p.operations.some((previous) => previous.id === id))
  assert.deepEqual(op, {
    kind: 'caption',
    cueId: 'new',
    start: 9,
    end: 12,
    text: '语句 new',
    status: 'applied',
  })
  const timeline = checkProject(next)
  assert.equal(timeline.duration, 8)
  assert.deepEqual(
    timeline.captions.map((c) => [c.start, c.end, c.text]),
    [
      [0, 1, '手写标题'],
      [5, 8, '语句 new'],
    ],
  )
  const repeated = { ...next, ...withTranscript(next, replacement) }
  assert.equal(repeated.operations.length, next.operations.length)
})

test('an empty, duplicate or out-of-source transcript cannot displace the current one', () => {
  const p = project({ transcript: [cue('old', 2, 4)], operations: [manual] })
  const initial = structuredClone(p)
  for (const bad of [[], [cue('x', 12, 13)], [cue('x', 1, 2), cue('x', 3, 4)]]) {
    assert.throws(() => withTranscript(p, bad), /语句|逐字稿/)
    assert.deepEqual(p, initial)
  }
})

test('deleting lines skips fully hidden speech and creates independently restorable source cuts', () => {
  const lines = [cue('last', 9, 11), cue('gone', 2.5, 3), cue('part', 1, 5)]
  const p = project({ transcript: lines, operations: [...prior, ...captionOps(lines)] })
  const initial = structuredClone(p)
  const steps = selectLines(p, lines, false)
  assert.deepEqual(p, initial)
  assert.deepEqual(
    steps.map((o) => [o.kind, o.status, o.cueId, o.start, o.end]),
    [
      ['cut', 'applied', 'part', 1, 5],
      ['cut', 'applied', 'last', 9, 11],
    ],
  )
  const result = checkProject({ ...p, operations: [...p.operations, ...steps] })
  assert.equal(result.duration, 4.5)
  assert.equal(result.captions.length, 0)
  const restored = checkProject({ ...p, operations: [...p.operations, steps[1]] })
  assert.equal(restored.duration, 6)
  assert.deepEqual(
    restored.captions.map((c) => [c.start, c.end, c.text]),
    [[1, 2.5, '语句 part']],
  )
})

test('keep-only removes the complement of unordered, overlapping and nested source cues', () => {
  const lines = [cue('end', 9, 10), cue('middle', 5, 7), cue('nested', 5.5, 6.5), cue('start', 1, 6)]
  const p = project({ transcript: lines })
  const steps = selectLines(p, lines, true)
  assert.deepEqual(
    steps.map((o) => [o.start, o.end]),
    [
      [0, 1],
      [7, 9],
      [10, 12],
    ],
  )
  assert.ok(steps.every((o) => o.kind === 'cut' && o.status === 'applied'))
  const result = { ...p, operations: [...p.operations, ...steps] }
  const timeline = checkProject(result)
  assert.equal(timeline.duration, 3.5)
  assert.deepEqual(
    timeline.clips.map((c) => [c.sourceStart, c.sourceEnd]),
    [
      [1, 2],
      [4, 7],
      [9, 10],
    ],
  )
  assert.throws(() => selectLines(result, lines, true), /只包含/)
})

test('keep-only does not create duplicate cuts across already removed gaps', () => {
  const steps = selectLines(project(), [cue('a', 1, 2), cue('b', 4, 7)], true)
  assert.deepEqual(
    steps.map((o) => [o.start, o.end]),
    [
      [0, 1],
      [7, 12],
    ],
  )
})

test('empty selections, removing everything and retaining less than one output frame fail', () => {
  const p = project()
  for (const keep of [true, false]) {
    assert.throws(() => selectLines(p, [], keep), /选择/)
    assert.throws(() => selectLines(p, [cue('hidden', 2, 4)], keep), /选择/)
  }
  assert.throws(() => selectLines(p, [cue('all', 0, 12)], false), /一帧/)
  assert.throws(() => selectLines(p, [cue('too-short', 4, 4.05)], true), /一帧/)
})

test('one output frame survives floating point subtraction away from time zero', () => {
  const p = project({ operations: [] })
  const steps = selectLines(p, [cue('frame', 2, 2 + 1 / 30)], true)
  const result = checkProject({ ...p, operations: steps })
  assert.ok(Math.abs(result.duration - 1 / 30) < 1e-8)
})

test('legacy version-1 projects without a transcript, variants or cue IDs still load and round-trip', () => {
  const legacy: Project = {
    version: 1,
    name: '旧工程',
    revision: 3,
    assets: [source],
    sequence: [source.id],
    ratio: 'original',
    operations: [manual, { id: 'trim', kind: 'cut', start: 1, end: 2, status: 'applied' }],
  }
  const saved = JSON.parse(serialize(legacy))
  assert.ok(!('versions' in saved) && !('transcript' in saved))
  assert.deepEqual(saved.assets, [{ id: source.id, path: source.path }])
  // The main process resolves saved paths and probes asset metadata on open.
  const reopened: Project = { ...saved, assets: [source] }
  assert.deepEqual(checkProject(reopened), checkProject(legacy))
  assert.equal(checkProject(reopened).duration, 11)
  const upgraded = { ...reopened, ...withTranscript(reopened, [cue('new', 3, 5)]) }
  assert.deepEqual(
    checkProject(upgraded).captions.map((c) => c.text),
    ['手写标题', '语句 new'],
  )
})

const variant: Variant = {
  id: 'one',
  name: '方案一',
  sequence: [source.id],
  ratio: '1:1',
  operations: [manual],
}
test('variants use their own sequence, transcript and operations against the shared asset library', () => {
  const p = project({
    sequence: [source.id, source.id],
    transcript: [cue('second', 18, 20)],
    versions: [variant, { ...variant, id: 'two', transcript: [cue('first', 6, 9)] }],
  })
  const saved = JSON.parse(serialize(p))
  assert.deepEqual(saved.versions, p.versions)
  assert.deepEqual(saved.transcript, p.transcript)
  const reopened = checkProject({ ...saved, assets: p.assets })
  assert.equal(reopened.duration, 20)
  assert.deepEqual(reopened.captions, [])
  const bad = { ...variant, transcript: [cue('past-end', 18, 20)] }
  assert.throws(() => checkProject({ ...p, versions: [bad] }), /原片/)
})

test('invalid variants cannot hide broken media or pending and disabled operations', () => {
  const check = (versions: unknown) => checkProject(project({ versions: versions as Variant[] }))
  const thirty = Array.from({ length: 30 }, (_, i) => ({ ...variant, id: String(i) }))
  assert.equal(check(thirty).duration, 8)
  for (const bad of [
    {},
    [...thirty, variant],
    [variant, variant],
    [{ ...variant, id: 3 }],
    [{ ...variant, name: null }],
    [{ ...variant, ratio: '4:3' }],
    [{ ...variant, sequence: ['absent'] }],
    [{ ...variant, sequence: [song.id] }],
    [{ ...variant, operations: [manual, manual] }],
    [{ ...variant, operations: [{ ...manual, status: 'pending', end: 13 }] }],
    [{ ...variant, operations: [{ ...manual, status: 'disabled', text: '' }] }],
    [{ ...variant, transcript: [cue('a', 1, 2), cue('a', 3, 5)] }],
  ])
    assert.throws(() => check(bad), /[\u4e00-\u9fff]/, JSON.stringify(bad))
})

test('malformed variant identities and null elements produce readable validation errors', () => {
  for (const bad of [
    null,
    { ...variant, id: ' ' },
    { ...variant, name: '' },
    { ...variant, operations: [null] },
  ]) {
    const p = project({ versions: [bad] as Variant[] })
    assert.throws(() => checkProject(p), /[\u4e00-\u9fff]/, JSON.stringify(bad))
  }
})
