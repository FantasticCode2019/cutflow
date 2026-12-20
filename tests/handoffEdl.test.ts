import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank } from '../src/core/document'
import type { Clip, Timeline } from '../src/core/types'
import { edlReview, writeEdl } from '../src/desktop/handoffEdl'

function clip(start: number, end: number, input = 0, speed = 1): Clip {
  const out = input + (end - start) * speed
  return {
    assetId: 'main',
    start,
    end,
    in: input,
    out,
    sourceStart: input,
    sourceEnd: out,
    volume: 1,
    zoom: 1,
    speed,
    opIds: [],
  }
}
function fixture(fps: number, ...clips: Clip[]) {
  const p = blank()
  p.name = 'Project\r\nFCM: DROP FRAME'
  p.fps = fps
  p.assets = [
    {
      id: 'main',
      kind: 'video',
      width: 320,
      height: 180,
      duration: 200000,
      fps,
      hasAudio: true,
      name: '保密.mp4',
      path: 'media/0001.mp4',
      url: '',
    },
  ]
  const t: Timeline = {
    duration: clips.at(-1)!.end,
    sourceDuration: 200000,
    clips,
    music: [],
    captions: [],
    fps,
  }
  return { p, t }
}

// Decode the four fields as integer frame counts without using the writer's
// time formatting or clock helpers. End timecodes are exclusive.
function readCuts(text: string, nominal: number) {
  const parse = (value: string) => {
    assert.match(value, /^\d{2}:\d{2}:\d{2}:\d{2}$/)
    const [h, m, s, f] = value.split(':').map(Number)
    assert.ok(h < 24 && m < 60 && s < 60 && f < nominal)
    return ((h * 60 + m) * 60 + s) * nominal + f
  }
  return text
    .split('\r\n')
    .filter((l) => /^\d/.test(l))
    .map((l, i) => {
      const fields = l.split(/\s+/)
      assert.equal(fields.length, 8)
      assert.deepEqual(fields.slice(0, 4), [String(i + 1).padStart(3, '0'), 'R0000001', 'V', 'C'])
      return fields.slice(4).map(parse)
    })
}

test('CMX3600 uses the NDF edit grid at all supported rates, without leaking private paths or title control lines', () => {
  for (const [fps, rate] of [
    [23.976, 24000 / 1001],
    [24, 24],
    [25, 25],
    [29.97, 30000 / 1001],
    [30, 30],
  ]) {
    const { p, t } = fixture(fps, clip(0, 60.3, 60), clip(60.3, 3601.1, 90))
    const data = writeEdl(p, t)
    assert.ok(data.startsWith('TITLE: CUTFLOW\r\nFCM: NON-DROP FRAME\r\n'))
    assert.ok(!data.includes('FCM: DROP') && !data.includes('保密'))
    assert.match(data, /\* FROM CLIP: media\/0001\.mp4/)
    const first = Math.round(rate * 60),
      cut = Math.round(rate * 60.3),
      second = Math.round(rate * 90),
      end = Math.round(rate * 3601.1)
    assert.deepEqual(readCuts(data, Math.round(rate)), [
      [first, first + cut, 0, cut],
      [second, second + end - cut, cut, end],
    ])
    p.assets[0].path = '../private.mov'
    assert.throws(() => writeEdl(p, t), /交接包/)
  }
})

test('CMX3600 clips both sides at a transition midpoint, skips zero-frame spans and adjusts retimed source time', () => {
  const { p, t } = fixture(25, clip(0, 0.001), clip(0.001, 5, 4.001), clip(4, 8, 10, 2), clip(8, 9, 33, 0.5))
  t.transitions = [{ id: 'x', style: 'fade', index: 2, start: 4, end: 5, duration: 1 }]
  const edl = writeEdl(p, t)
  assert.deepEqual(readCuts(edl, 25), [
    [100, 213, 0, 113],
    [275, 450, 113, 200],
    [825, 838, 200, 225],
  ])
  assert.match(edl, /M2\s+R0000001\s+50\.0\s+00:00:11:00/)
  assert.match(edl, /M2\s+R0000001\s+12\.5\s+00:00:33:00/)
  const review = edlReview(p, t)
  assert.deepEqual(review.blockers, [])
  for (const m of ['转场', 'M2', '跳过']) assert.ok(review.warnings.some((s) => s.includes(m)))
})

test('CMX3600 preflight and export enforce the same clock and entry limits', () => {
  for (const fps of [35, 50, 59.94, 60]) {
    const { p, t } = fixture(fps, clip(0, 1))
    assert.match(edlReview(p, t).blockers.join(''), /fps/)
    assert.throws(() => writeEdl(p, t), /fps/)
  }
  const { p, t } = fixture(24, ...Array.from({ length: 999 }, (_, i) => clip(i, i + 1)))
  assert.equal(readCuts(writeEdl(p, t), 24).length, 999)
  t.clips.push(clip(999, 1000))
  t.duration = 1000
  assert.match(edlReview(p, t).blockers.join(''), /999/)
  assert.throws(() => writeEdl(p, t), /999/)
  const large = fixture(24, clip(0, 1, 86399))
  assert.match(edlReview(large.p, large.t).blockers.join(''), /时码/)
})
