import { test } from 'node:test'
import assert from 'node:assert/strict'
import { proofPlan } from '../src/core/proof'
import type { Timeline } from '../src/core/types'

function sample(): Timeline {
  return {
    duration: 22,
    sourceDuration: 22,
    clips: [
      {
        assetId: 'a',
        start: 0,
        end: 22,
        in: 1,
        out: 23,
        speed: 1,
        volume: 1,
        zoom: 1,
        sourceStart: 0,
        sourceEnd: 22,
        opIds: [],
        motion: 1.2,
        motionRange: { start: 0, end: 22 },
      },
    ],
    music: [{ id: 'music', assetId: 'sound', volume: 0.5, start: 2, end: 18, mediaOffset: 1 }],
    overlays: [
      {
        id: 'layer',
        assetId: 'overlay',
        start: 3,
        end: 17,
        mediaOffset: 4,
        layer: {
          track: 1,
          x: 50,
          y: 50,
          scale: 0.5,
          rotation: 0,
          opacity: 1,
          keys: [
            { time: 5, x: 20, y: 20 },
            { time: 17, x: 70, y: 70 },
          ],
        },
      },
    ],
    captions: [{ id: 'cue', text: '测试', start: 4, end: 15, emphasis: true }],
  }
}

test('selection is half-open on the output grid and preserves source offsets and motion', () => {
  const t = sample(),
    original = structuredClone(t)
  const plan = proofPlan(t, [9.931, 12.01])
  assert.deepEqual([plan.fromFrame, plan.toFrame], [297, 361])
  assert.deepEqual(
    plan.parts.map((p) => p.frames),
    [3, 61],
  )
  const { timeline: b } = plan.parts[1]
  assert.equal(b.clips[0].in, 11)
  assert.deepEqual(b.clips[0].motionRange, { start: -10, end: 12 })
  assert.equal(b.music[0].mediaOffset, 9)
  assert.equal(b.overlays![0].mediaOffset, 11)
  assert.deepEqual(b.overlays![0].layer?.keys, t.overlays![0].layer?.keys)
  assert.equal(b.captions[0].emphasis, false)
  assert.equal(b.captions[0].start, 0)
  assert.equal(proofPlan(t, [10, 20]).parts.length, 1)
  assert.deepEqual(t, original)
})

test('selection validation rejects malformed and empty windows but covers the last fractional frame', () => {
  const t = sample()
  for (const invalid of [[0, 0], [1, 0], [1, 22.1], [-1, 2], [NaN, 1], [1, Infinity], [0], null]) {
    assert.throws(() => proofPlan(t, invalid as [number, number]), /选区/)
  }
  t.duration = 22.006
  assert.deepEqual(
    proofPlan(t, [22, 22.006]).parts.map((p) => p.frames),
    [1],
  )
  assert.throws(() => proofPlan({ ...t, duration: 0.001 }), /一帧/)
})

test('preserve state across overlapping fades, entrances, and temporal audio or video processing', () => {
  const t = sample()
  t.fades = [{ id: 'fade', start: 9.5, end: 10.5 }]
  t.captions[0].start = 10.4
  const piece = proofPlan(t, [10, 10.6]).parts[0]
  assert.deepEqual(piece.window, { fromFrame: 15, toFrame: 33 })
  assert.ok(piece.timeline.captions[0].emphasis)
  assert.equal(proofPlan(t).parts[0].frames, 321)
  for (const effect of ['denoise', 'voice', 'duck', 'loudness', 'stabilize', 'unknown']) {
    const target: Timeline = {
      ...t,
      effects: [{ kind: 'effect', effect, status: 'applied', start: 1, end: 12, id: 'fx' }],
    }
    const plan = proofPlan(target, [12, 17])
    assert.equal(plan.continuous, true)
    assert.equal(plan.parts[0].timeline, target)
    assert.deepEqual(plan.parts[0].window, { fromFrame: 360, toFrame: 510 })
  }
  assert.ok(proofPlan(t, [1, 2], { lufs: -14 }).continuous)
  assert.ok(proofPlan(t, [1, 2], { wave: true }).continuous)
})

test('rebasing a half-frame or half-sample never changes the absolute rounded clock', () => {
  for (const duration of [10.35, 10.45, 10.85, 11.35, 20.15, 10 + 0.5 / 48000 + 0.3]) {
    const t = sample()
    t.duration = duration
    t.clips[0].end = duration
    const { parts } = proofPlan(t)
    const part = parts.at(-1)!
    const start = Math.floor(duration / 10) * 10
    assert.equal(part.window.toFrame, Math.round(part.timeline.duration * 30))
    for (const rate of [30, 48_000]) {
      assert.equal(Math.round(part.timeline.clips[0].end * rate), Math.round(duration * rate) - start * rate)
    }
  }
})
