import assert from 'node:assert/strict'
import { test } from 'node:test'
import { finishingOps } from '../src/core/finishing'
import { compile, toOutput } from '../src/core/timeline'
import type { Asset, Operation, Project } from '../src/core/types'

function asset(id: string, name: string, duration: number, kind: Asset['kind'] = 'video'): Asset {
  return { id, name, duration, kind, hasAudio: true, path: name, url: '', width: 640, height: 360, fps: 30 }
}

function project(extra: Partial<Project> = {}): Project {
  return {
    name: '剪辑示例',
    revision: 1,
    version: 1,
    ratio: '16:9',
    assets: [asset('main', '主镜头.mp4', 12)],
    sequence: ['main'],
    operations: [],
    ...extra,
  }
}

function finish(p: Project, kind: Parameters<typeof finishingOps>[2], prompt = '自动处理') {
  const snapshot = structuredClone(p)
  const ops = finishingOps(p, compile(p), kind, prompt)
  assert.deepEqual(p, snapshot)
  assert.equal(new Set(ops.map((o) => o.id)).size, ops.length)
  assert.ok(ops.every((o) => o.kind === kind && o.status === 'pending' && o.prompt === prompt))
  const queued = { ...p, operations: [...p.operations, ...ops] }
  assert.deepEqual(compile(queued), compile(p))
  const applied = compile({
    ...p,
    operations: [...p.operations, ...ops.map((o) => ({ ...o, status: 'applied' as const }))],
  })
  return { ops, queued, applied }
}

test('through-black transitions remain centered after retiming, cuts, repeats and manual splits', () => {
  const p = project({
    sequence: ['main', 'main'],
    operations: [
      { id: 'faster', kind: 'speed', start: 0, end: 4, value: 2, status: 'applied' },
      { id: 'cut', kind: 'cut', start: 4, end: 6, status: 'applied' },
      { id: 'volume', kind: 'volume', start: 7, end: 9, value: 0.6, status: 'applied' },
      { id: 'manual', kind: 'split', start: 10, end: 10, status: 'applied' },
      { id: 'ignored', kind: 'split', start: 14, end: 14, status: 'disabled' },
    ],
  })
  const { ops, applied, queued } = finish(p, 'fade')
  assert.deepEqual(
    ops.map((o) => [o.start, o.end]),
    [
      [3.5, 6.25],
      [9.75, 10.25],
      [11.75, 12.25],
    ],
  )
  assert.deepEqual(
    applied.fades?.map((f) => [f.start, f.end]),
    [
      [1.75, 2.25],
      [5.75, 6.25],
      [7.75, 8.25],
    ],
  )
  assert.throws(() => finish(queued, 'fade'), /转场/)
  const withoutCuts = project({ operations: [p.operations[0], p.operations[2]] })
  assert.throws(() => finish(withoutCuts, 'fade'), /分割/)
})

test('nearby splits shorten transitions instead of stacking effects', () => {
  const p = project({
    operations: [2, 2.2, 6].map((n) => ({
      id: String(n),
      kind: 'split',
      start: n,
      end: n,
      status: 'applied',
    })),
  })
  const { ops } = finish(p, 'fade')
  assert.equal(ops.length, 3)
  assert.ok(ops[0].end <= ops[1].start + 1e-8)
  assert.equal(ops[2].end - ops[2].start, 0.5)
})

test('gentle zoom ends on a picture edit, never on a property-only boundary', () => {
  const p = project({
    operations: [
      { id: 'vol', kind: 'volume', start: 0, end: 3, value: 0.5, status: 'applied' },
      { id: 'split', kind: 'split', start: 6, end: 6, status: 'applied' },
    ],
  })
  const { ops, queued, applied } = finish(p, 'motion')
  assert.deepEqual(
    ops.map((o) => [o.start, o.end, o.value]),
    [
      [3, 6, 1.08],
      [6, 12, 1.08],
    ],
  )
  assert.equal(applied.clips.at(-1)?.motion, 1.08)
  assert.throws(() => finish(queued, 'motion'), /动态缩放/)
})

test('music preference uses filename, mood or duration, covering the visible timeline once', () => {
  const p = project({
    assets: [
      ...project().assets,
      asset('short', 'happy-upbeat.mp3', 3, 'audio'),
      asset('calm', '深夜舒缓.mp3', 9, 'audio'),
      asset('fit', 'song.wav', 10, 'audio'),
    ],
    operations: [{ id: 'intro', kind: 'cut', start: 0, end: 2, status: 'applied' }],
  })
  const { ops, applied, queued } = finish(p, 'music', '请添加轻快的背景音乐')
  assert.deepEqual(
    ops.map((o) => [o.start, o.end, o.value, o.assetId]),
    [[2, 12, 0.18, 'short']],
  )
  assert.deepEqual(
    applied.music.map((m) => [m.start, m.end]),
    [[0, 10]],
  )
  assert.equal(finish(p, 'music', 'calm background music').ops[0].assetId, 'calm')
  assert.equal(finish(p, 'music', '使用“深夜舒缓.mp3”做轻快配乐').ops[0].assetId, 'calm')
  assert.equal(finish(p, 'music').ops[0].assetId, 'fit')
  assert.throws(() => finish(queued, 'music'), /已有配乐/)
})

test('bilingual B-roll matches visible lines and uses output duration without touching the sequence', () => {
  const p = project({
    assets: [
      ...project().assets,
      asset('station', 'railwayStation.mp4', 9),
      asset('coast', '海边风景_01.mp4', 1.5),
      asset('bird', 'bird.mp4', 4),
    ],
    operations: [
      { id: 'cut', kind: 'cut', start: 0, end: 2, status: 'applied' },
      { id: 'speed', kind: 'speed', start: 2, end: 6, value: 2, status: 'applied' },
    ],
    transcript: [
      { id: 'hidden', start: 0, end: 1, text: 'bird' },
      { id: 'scene1', start: 2, end: 5, text: '接下来欣赏海边风景。' },
      { id: 'scene2', start: 7, end: 9, text: 'At the railway station.' },
    ],
  })
  const { ops, applied } = finish(p, 'overlay')
  assert.deepEqual(
    ops.map((o) => [o.assetId, o.start, o.end]),
    [
      ['coast', 2, 5],
      ['station', 7, 10],
    ],
  )
  assert.deepEqual(
    applied.overlays?.map((o) => [o.start, o.end]),
    [
      [0, 1.5],
      [3, 6],
    ],
  )
  assert.equal(applied.duration, compile(p).duration)
  assert.ok(applied.clips.every((c) => c.assetId === 'main'))
})

test('without text, B-roll uses visible joins, avoids queued overlays and caps each batch at eight', () => {
  const p = project({
    assets: [...project().assets, asset('a', 'shot1.mp4', 6)],
    operations: [{ id: 'split', kind: 'split', start: 6, end: 6, status: 'applied' }],
  })
  const { ops, queued } = finish(p, 'overlay')
  assert.deepEqual(
    ops.map((o) => [o.start, o.end]),
    [[6, 9]],
  )
  assert.throws(() => finish(queued, 'overlay'), /导入/)
  const more = project({ ...queued, assets: [...queued.assets, asset('b', 'shot2.mp4', 2)] })
  const [next] = finish(more, 'overlay').ops
  assert.equal(next.assetId, 'b')
  assert.ok(next.end <= 6 || next.start >= 9)
  const many = project({
    sequence: Array(5).fill('main'),
    assets: [
      ...project().assets,
      ...Array.from({ length: 12 }, (_, i) => asset('b' + i, 'shot' + i + '.mp4', 4)),
    ],
  })
  const batch = finish(many, 'overlay').ops
  assert.equal(batch.length, 8)
  const t = compile(many)
  for (const [i, op] of batch.entries()) {
    assert.ok(!i || batch[i - 1].end <= op.start + 1e-8)
    assert.ok(toOutput(t, op.end) - toOutput(t, op.start) <= 3 + 1e-8)
  }
})

test('missing source media and empty timelines explain how to proceed', () => {
  assert.throws(() => finish(project(), 'music'), /音频/)
  assert.throws(() => finish(project(), 'overlay'), /导入/)
  assert.throws(() => finish(project({ sequence: [] }), 'motion'), /时间线/)
})
