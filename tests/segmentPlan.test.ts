import assert from 'node:assert/strict'
import { test } from 'node:test'
import { frameClock } from '../src/core/encoding'
import { exportWindow } from '../src/core/exportRange'
import { graphicCues } from '../src/core/graphics'
import { segmentPlan } from '../src/core/segmentPlan'
import type { Clip, Operation, Timeline } from '../src/core/types'

function clip(start: number, end: number, speed = 1, assetId = 'main'): Clip {
  return {
    assetId,
    start,
    end,
    in: 1,
    out: 1 + (end - start) * speed,
    sourceStart: start,
    sourceEnd: start + (end - start) * speed,
    speed,
    zoom: 1,
    volume: 0.7,
    opIds: ['volume'],
  }
}

function movie(duration: number): Timeline {
  return { fps: 30, duration, sourceDuration: duration, clips: [clip(0, duration)], captions: [], music: [] }
}

function effect(name: string, start = 0, end = 20): Operation {
  return { id: name, effect: name, kind: 'effect', start, end, status: 'applied' }
}

test('absolute output clock gives contiguous NTSC windows and stable internal cuts after selection changes', () => {
  for (const label of [23.976, 24, 29.97, 35, 59.94, 60]) {
    const c = frameClock(label)
    const t = movie(249.07)
    const parts = segmentPlan(t, label).parts
    const cuts = [0, 60, 120, 180, 240, 249.07].map(c.frame)
    assert.deepEqual(
      parts.map((p) => p.frames),
      cuts.slice(1).map((f, i) => f - cuts[i]),
    )
    const selection: [number, number] = [12.43, 213.008]
    const selected = segmentPlan(t, label, selection).parts
    const { fromFrame, toFrame } = exportWindow(t.duration, label, selection)
    assert.equal(
      selected.reduce((sum, p) => sum + p.frames, 0),
      toFrame - fromFrame,
    )
    assert.deepEqual(selected.slice(1, -1), parts.slice(1, 3))
    assert.equal(selected[0].frames, cuts[1] - fromFrame)
    assert.equal(selected.at(-1)!.frames, toFrame - cuts[3])
    for (const part of [...parts, ...selected]) {
      assert.equal(c.frame(part.timeline.duration), part.window.toFrame)
      assert.equal(part.window.toFrame - part.window.fromFrame, part.frames)
    }
  }
})

test('keep off-grid video phase, motion start and the original bitmap keys across video cuts', () => {
  const t = movie(20.013)
  const first = 1.012
  t.clips = [clip(0, first), { ...clip(first, t.duration), motion: 1.2 }]
  t.effects = [{ ...effect('graphic'), params: { style: 'progress' } }]
  t.overlays = [{ id: 'b', start: 1, end: 18, assetId: 'b', mediaOffset: 4 }]
  const c = frameClock(29.97),
    at = c.frame(10) / c.fps
  // This pose can straddle a boundary and must match the full bitmap ID.
  const bitmap = graphicCues(t).find((cue) => cue.start <= at && cue.end > at)!
  const part = segmentPlan(t, 29.97, undefined, 10).parts[1]
  const local = part.timeline.clips[0]
  assert.equal(local.videoIn, 1 + (c.frame(10) - c.frame(first)) / c.fps)
  assert.notEqual(local.videoIn, local.in)
  assert.equal(c.frame(local.motionRange!.start), c.frame(first) - c.frame(10))
  assert.equal(part.timeline.overlays![0].mediaOffset, 4 + at - 1)
  assert.equal(graphicCues(part.timeline)[0].id, bitmap.id)
  assert.equal(graphicCues(part.timeline)[0].start, 0)
})

test('do not cut through a crossfade, an overlapping dip, an off-grid caption entrance or a speed edit', () => {
  const t = movie(9)
  t.clips = [clip(0, 2.2), clip(1.8, 3.6, 1, 'next'), clip(3.6, 4.25, 1.3, 'next'), clip(4.25, 9, 1, 'next')]
  t.transitions = [{ id: 'tr', index: 1, start: 1.8, end: 2.2, style: 'fade', duration: 0.4 }]
  t.fades = [{ id: 'fade', start: 2.1, end: 2.5 }]
  t.captions = [{ id: 'cue', text: 'Hi', start: 2.45, end: 3.5, emphasis: true }]
  const plan = segmentPlan(t, 24, undefined, 2)
  // The first entrance starts at frame 59 and needs all eight poses.
  assert.equal(plan.parts[0].frames, 67)
  assert.equal(plan.parts[0].timeline.transitions![0].index, 1)
  assert.equal(plan.parts[0].timeline.fades![0].end, 2.5)
  assert.equal(plan.parts[0].timeline.captions[0].emphasis, true)
  assert.equal(plan.parts[1].timeline.captions[0].emphasis, false)
  assert.equal(plan.parts[0].frames + plan.parts[1].frames, 102)
  assert.equal(plan.parts[1].timeline.clips.at(-1)!.speed, 1.3)
  const selected = segmentPlan(t, 24, [1.93, 4.22], 2)
  assert.equal(selected.parts[0].window.fromFrame, 47 - 42)
  assert.equal(selected.parts[0].timeline.transitions![0].index, 1)
  assert.equal(
    selected.parts.reduce((sum, p) => sum + p.frames, 0),
    102 - 47,
  )
  // The final speed section is rendered with context and then trimmed.
  const tail = segmentPlan(t, 24, [1.7, 4.09], 2).parts.at(-1)!
  assert.equal(tail.frames, 99 - 86)
  assert.equal(frameClock(24).frame(tail.timeline.duration), 102 - 86)
})

test('keep the original left edge of an emphasis cue that begins between output frames', () => {
  const t = movie(6)
  t.captions = [{ id: 'cue', text: 'Hi', start: 1.999, end: 3, emphasis: true }]
  const first = segmentPlan(t, 24, [2, 5.5], 2).parts[0]
  assert.equal(first.window.fromFrame, 1)
  assert.equal(first.timeline.captions[0].emphasis, true)
  assert.equal(first.timeline.captions[0].start, 1.999 - 47 / 24)
})

test('continuous audio settings cannot affect video parts or mutate the original project', () => {
  const t = movie(20)
  const before = segmentPlan(t, 30, undefined, 5)
  t.music = [{ id: 'song', assetId: 'audio', start: 0, end: 20, volume: 1, floating: true, speed: 2 }]
  t.effects = ['duck', 'eq', 'noise', 'compressor', 'voice', 'loudness'].map((name) => effect(name))
  t.clips[0].volume = 0
  const original = structuredClone(t)
  const plan = segmentPlan(t, 30, undefined, 5)
  assert.equal(plan.parts.length, 4)
  assert.ok(plan.parts.every((p) => !p.timeline.effects?.length && !p.timeline.music.length))
  assert.deepEqual(plan, before)
  assert.deepEqual(t, original)
})

test('unsafe or excessively large plans use a continuous render; invalid ranges fail validation', () => {
  const t = movie(20)
  for (const name of ['denoise', 'stabilize', 'lut', 'unknown']) {
    const plan = segmentPlan({ ...t, effects: [effect(name)] }, 30, undefined, 5)
    assert.deepEqual(plan.parts, [])
    assert.match(plan.reason!, /连续/)
  }
  assert.match(segmentPlan(t, 30).reason!, /不超过/)
  assert.match(segmentPlan({ ...t, clips: [clip(0, 20, 2)] }, 30, undefined, 5).reason!, /切点/)
  assert.match(segmentPlan(movie(5000), 30, undefined, 1).reason!, /数量/)
  assert.throws(() => segmentPlan(t, 30, [0.00001, 0.00002]), /选区/)
  assert.throws(() => segmentPlan(t, 30, [20, 21]), /选区/)
  assert.throws(() => segmentPlan(t, 30, undefined, 0), /分段时长/)
})
