import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, checkProject, serialize, editSnapshot } from '../src/core/document'
import { applyMix } from '../src/core/mixEdit'
import { defaultChannel, mixGain, validateMixer, sliceMixer, type Mixer } from '../src/core/mixer'
import { editProject } from '../src/cli/edit'
import type { Project, Asset } from '../src/core/types'
const video: Asset = {
  id: 'a',
  name: 'a.mp4',
  path: '/a.mp4',
  duration: 8,
  width: 640,
  height: 360,
  hasAudio: true,
  kind: 'video',
  fps: 30,
  url: '',
}
const audio: Asset = {
  ...video,
  kind: 'audio',
  recording: true,
  id: 'b',
  name: 'a.wav',
  path: '/a.wav',
  width: 0,
  height: 0,
  fps: 0,
}
const p: Project = {
  ...blank(),
  assets: [video, audio],
  sequence: ['a'],
  operations: [
    { id: 'v', kind: 'volume', start: 0, end: 8, value: 0, status: 'applied' },
    { id: 'rec', kind: 'music', start: 0, end: 8, assetId: 'b', detached: true, status: 'applied' },
  ],
}
test('CLI updates only requested channels, persists v8 and rejects unsupported values', () => {
  const a = editProject(p, [
    { kind: 'mixer', bus: 'music', gain: 0.5 },
    { kind: 'mixer', bus: 'music', muted: true },
    { kind: 'mixer', bus: 'sound', gain: 0.9 },
  ])
  assert.equal(mixGain(a.mixer, 'sound', 1), 0.9)
  assert.equal(mixGain(a.mixer, 'music', 1), 0)
  assert.equal(a.mixer?.music?.gain, 0.5)
  assert.equal(JSON.parse(serialize(a)).version, 8)
  assert.deepEqual(editSnapshot(a).mixer, a.mixer)
  assert.equal(p.mixer, undefined)
  assert.throws(
    () => editProject({ ...a, trackLocks: ['sound'] }, [{ kind: 'mixer', bus: 'recording', solo: true }]),
    /锁定/,
  )
  for (const invalid of [
    { bus: 'other', muted: true },
    { bus: 'sound', gain: 1.1 },
    {
      bus: 'music',
      keys: [
        { time: 1, gain: 1 },
        { time: 0, gain: 0 },
      ],
    },
  ])
    assert.throws(() => editProject(p, [{ kind: 'mixer', ...invalid }]))
  for (const value of [
    null,
    [],
    { bad: {} },
    { music: { ...defaultChannel(), keys: new Array(65).fill({ time: 0, gain: 1 }) } },
  ])
    assert.throws(() => validateMixer(value))
})
test('cropping across a long fade interpolates both sides on the output clock', () => {
  const m: Mixer = {
    sound: {
      ...defaultChannel(),
      gain: 0.8,
      keys: [
        { time: 0, gain: 1 },
        { time: 7, gain: 0.1 },
        { time: 15, gain: 1 },
      ],
    },
  }
  const piece = sliceMixer(m, 4, 12)
  for (const time of [0, 0.5, 2.9, 3, 5, 7.9, 8])
    assert(Math.abs(mixGain(m, 'sound', time + 4) - mixGain(piece, 'sound', time)) < 1e-10)
})
test('advancing a separated take trims its file in-point, reversing the shift starts from the old source', () => {
  const early = editProject(p, [{ kind: 'audio-shift', id: 'rec', seconds: -0.25 }])
  const shifted = checkProject(early).music[0]
  assert.equal(shifted.start, 0)
  assert.equal(shifted.end, 7.75)
  assert.equal(shifted.mediaOffset, 0.25)
  assert.equal(shifted.floating, true)
  const late = applyMix(early, undefined, { rec: 7.9 })
  assert.equal(checkProject(late).music[0].start, 7.9)
  assert.equal(checkProject(late).music[0].mediaOffset, 0)
  const reset = applyMix(late, undefined, { rec: 0 })
  assert.deepEqual(checkProject(reset), checkProject(p))
  assert.throws(() => applyMix(early, undefined, { rec: 8 }), /范围/)
  assert.throws(() => applyMix(early, undefined, { v: 1 }), /分离音频/)
})
