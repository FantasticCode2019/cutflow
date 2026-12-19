import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, checkProject, serialize } from '../src/core/document'
import { compile } from '../src/core/timeline'
import { moveClip, insertClip } from '../src/core/rearrange'
import type { Asset, Project, Operation } from '../src/core/types'
function media(id: string, duration = 5): Asset {
  return {
    id,
    name: id,
    path: id,
    url: '',
    duration,
    kind: id === 'song' ? 'audio' : 'video',
    hasAudio: true,
    width: 160,
    height: 90,
    fps: 30,
  }
}
function op(kind: Operation['kind'], start: number, end: number, extra: Partial<Operation> = {}): Operation {
  return { id: crypto.randomUUID(), kind, start, end, status: 'applied', ...extra }
}
function setup(): Project {
  return {
    ...blank(),
    assets: [media('a'), media('b'), media('c'), media('song', 3), media('x', 2)],
    sequence: ['a', 'b', 'c'],
  }
}
test('both directions move one clip and preserve source media, local edits, variants and history input', () => {
  const p = setup()
  p.operations = [
    op('speed', 5, 10, { value: 2 }),
    op('volume', 5, 10, { value: 0.35 }),
    op('caption', 6, 7, { text: 'B' }),
    op('music', 5, 9, { assetId: 'song' }),
    op('overlay', 6, 8, { assetId: 'a' }),
    op('effect', 6, 8, {
      effect: 'mosaic',
      params: { x: 0, y: 0, width: 25, height: 25, block: 18 },
      status: 'pending',
    }),
  ]
  const snapshot = serialize(p)
  const moved = moveClip(p, 1, 0)!
  assert.equal(serialize(p), snapshot)
  assert.equal(moved.time, 0)
  assert.deepEqual(moved.project.sequence, ['b', 'a', 'c'])
  const t = checkProject(moved.project)
  assert.equal(t.duration, 12.5)
  assert.equal(t.clips[0].speed, 2)
  assert.equal(t.clips[0].volume, 0.35)
  assert.deepEqual(
    t.captions.map((c) => [c.start, c.end]),
    [[0.5, 1]],
  )
  assert.deepEqual(
    t.music.map((c) => [c.start, c.end]),
    [[0, 2]],
  )
  assert.equal(t.overlays![0].start, 0.5)
  assert.equal(moved.project.operations.at(-1)?.status, 'pending')
  assert.equal(moved.project.operations.at(-1)?.start, 1)
  const returned = moveClip(moved.project, 0, 2)!
  assert.deepEqual(compile(returned.project), compile(p))
  assert.equal(moveClip(p, 1, 2), null)
  assert.throws(() => moveClip(p, 1, 4), /插入/)
})

test('split occurrence moves without duplicating visible frames or losing hidden cuts', () => {
  const p = setup()
  p.sequence = ['a', 'a']
  p.operations = [op('split', 2, 2), op('cut', 4, 5), op('caption', 2, 3, { text: '一' })]
  const next = moveClip(p, 1, 3)!
  const t = compile(next.project)
  assert.deepEqual(
    t.clips.map((c) => [c.in, c.out]),
    [
      [0, 2],
      [0, 5],
      [2, 4],
    ],
  )
  assert.equal(t.duration, 9)
  assert.equal(t.sourceDuration, 10)
  assert.equal(t.captions[0].start, 7)
  assert.equal(next.time, 7)
  const restored = compile({
    ...next.project,
    operations: next.project.operations.filter((o) => o.kind !== 'cut'),
  })
  assert.equal(restored.duration, 10)
  assert.equal(JSON.parse(serialize(next.project)).version, 2)
})

test('playhead insertion splits crossing text, retains cue linkage and advances B-roll and music by edited time', () => {
  const p = setup()
  p.sequence = ['a']
  p.transcript = [{ id: 'cue', start: 0.5, end: 4, text: 'hello' }]
  p.operations = [
    op('speed', 0, 5, { value: 2 }),
    op('caption', 0.5, 4, { cueId: 'cue', text: 'hello' }),
    op('music', 0.5, 4, { assetId: 'song', mediaOffset: 2.75 }),
    op('overlay', 0.5, 4, { assetId: 'b' }),
    op('music', 0, 5, { assetId: 'song' }),
  ]
  const result = insertClip(p, 'x', { time: 1 })
  const t = checkProject(result.project)
  assert.equal(result.time, 1)
  assert.equal(t.duration, 4.5)
  assert.equal(t.clips[1].speed, 1)
  assert.deepEqual(
    t.captions.map((c) => [c.start, c.end]),
    [
      [0.25, 1],
      [3, 4],
    ],
  )
  assert.equal(t.overlays![1].mediaOffset, 0.75)
  assert.equal(t.music[1].mediaOffset, 0.5)
  assert.equal(t.music[2].end, 4.5)
  assert.ok(result.splitText)
  const ids = result.project.transcript!.map((c) => c.id)
  assert.equal(new Set(ids).size, 2)
  assert.deepEqual(
    result.project.operations.filter((o) => o.kind === 'caption').map((o) => o.cueId),
    ids,
  )
})

test('insert into blank or existing timeline at gaps, avoid ambiguous overlaps', () => {
  const p = setup()
  assert.deepEqual(insertClip({ ...p, sequence: [] }, 'a', { before: 0 }).project.sequence, ['a'])
  assert.deepEqual(insertClip(p, 'x', { before: 1 }).project.sequence, ['a', 'x', 'b', 'c'])
  assert.throws(() => insertClip(p, 'song', { time: 1 }), /视频/)
  p.operations = [op('effect', 0, 15, { effect: 'transition', params: { style: 'fade', duration: 0.4 } })]
  assert.throws(() => insertClip(p, 'x', { time: 4.8 }), /转场/)
  assert.equal(compile(insertClip(p, 'x', { before: 1 }).project).transitions?.length, 3)
})

test('all moves of a cut and retimed sequence preserve the exact source segments', () => {
  let p = setup()
  p.operations = [
    op('cut', 1.72, 2.1),
    op('speed', 3.21, 7.42, { value: 1.3 }),
    op('volume', 6.15, 11.02, { value: 0.5 }),
  ]
  const identity = (p: Project) =>
    compile(p)
      .clips.map((c) => [c.assetId, c.in.toFixed(5), c.out.toFixed(5), c.volume, c.speed].join('|'))
      .sort()
  const expected = identity(p)
  for (let i = 0; i < 60; i++) {
    const count = compile(p).clips.length
    p = moveClip(p, i % count, (i * 7 + 3) % (count + 1))?.project ?? p
    assert.deepEqual(identity(p), expected)
  }
})
