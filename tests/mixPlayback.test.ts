import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { defaultChannel } from '../src/core/mixer'
import {
  clipPlaybackGain,
  lanePlaybackGain,
  musicPlayback,
  nextAudio,
  recordingPlayback,
} from '../src/core/recordingPlayback'
import type { Asset, Project } from '../src/core/types'

const clip: Asset = {
  id: 'main',
  path: 'main.mp4',
  url: '',
  name: 'main',
  duration: 4,
  width: 640,
  height: 360,
  fps: 30,
  hasAudio: true,
  kind: 'video',
}
const audio: Asset = { ...clip, kind: 'audio', id: 'voice', recording: true }
const bed: Asset = { ...audio, id: 'bed', recording: false }
const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' vs ' + expected)

function movie(audioShift?: number) {
  // The 2x outgoing recording meets the original sound of the next shot at
  // output 1.6s. Scrubbing back must evaluate the same gains in reverse.
  const keys = [
    { time: 1.6, gain: 0 },
    { time: 2, gain: 1 },
  ]
  const project: Project = {
    ...blank(),
    assets: [clip, audio, bed],
    sequence: [clip.id, clip.id],
    mixer: {
      sound: { ...defaultChannel(), gain: 0.5, keys },
      recording: { ...defaultChannel(), gain: 0.25 },
      music: { ...defaultChannel(), gain: 0.8, keys },
    },
    operations: [
      { id: 'fast', kind: 'speed', start: 0, end: 4, value: 2, status: 'applied' },
      { id: 'muted', kind: 'volume', start: 0, end: 4, value: 0, status: 'applied' },
      { id: 'original', kind: 'volume', start: 4, end: 8, value: 0.75, status: 'applied' },
      {
        id: 'join',
        kind: 'effect',
        effect: 'transition',
        params: { style: 'fade', duration: 0.4 },
        start: 0,
        end: 8,
        status: 'applied',
      },
      {
        id: 'take',
        kind: 'music',
        assetId: audio.id,
        detached: true,
        audioShift,
        start: 0,
        end: 4,
        value: 0.8,
        status: 'applied',
      },
      { id: 'song', kind: 'music', assetId: bed.id, start: 0, end: 8, value: 0.5, status: 'applied' },
    ],
  }
  const timeline = checkProject(project)
  const { separate, lanes } = recordingPlayback(timeline, new Map(project.assets.map((a) => [a.id, a])))
  const [[song]] = musicPlayback(timeline)
  const [[take], [original]] = lanes
  assert.deepEqual([...separate], [timeline.clips[1]])
  assert.deepEqual([song.id, take.id, original.assetId], ['song', 'take', clip.id])
  return { timeline, lanes, take, original, song }
}

test('preview applies output-time envelopes to the video, the overlapping original and the looping bed', () => {
  const { timeline: t, take, original, song } = movie()
  for (const time of [1.8, 1.9, 1.6, 1.7]) {
    const phase = (time - 1.6) / 0.4
    close(clipPlaybackGain(t, t.clips[1], time), 0.75 * 0.5 * phase)
    close(lanePlaybackGain(t, original, false, time), 0.75 * 0.5 * phase * phase)
    close(lanePlaybackGain(t, take, false, time), 0.8 * 0.25 * (1 - phase))
    close(lanePlaybackGain(t, song, true, time), 0.5 * 0.8 * phase)
  }
  t.mixer = undefined
  close(clipPlaybackGain(t, t.clips[1], 2), 0.75)
  close(lanePlaybackGain(t, original, false, 1.8), 0.375)
  close(lanePlaybackGain(t, take, false, 1.8), 0.4)
  close(lanePlaybackGain(t, song, true, 1.8), 0.5)
})

test('shifted recordings play once on their own lane, without the original crossfade, respecting solo and mute', () => {
  const { timeline: t, lanes, take, original, song } = movie(0.5)
  assert.equal(take.floating, true)
  assert.equal(take.speed, 2)
  assert.deepEqual([take.start, take.end], [0.5, 2.5])
  assert.equal(nextAudio(lanes[0], 2.5), 1)
  assert.deepEqual(musicPlayback(t), [[song]])
  close(lanePlaybackGain(t, take, false, 0.4), 0)
  close(lanePlaybackGain(t, take, false, 1.8), 0.2)
  close(lanePlaybackGain(t, take, false, 2.3), 0.2)
  close(lanePlaybackGain(t, take, false, 2.5), 0)
  t.mixer!.recording!.solo = true
  close(lanePlaybackGain(t, take, false, 1.8), 0.2)
  close(lanePlaybackGain(t, original, false, 1.8), 0)
  close(clipPlaybackGain(t, t.clips[1], 1.8), 0)
  close(lanePlaybackGain(t, song, true, 1.8), 0)
  t.mixer!.recording!.muted = true
  t.mixer!.sound!.solo = true
  close(lanePlaybackGain(t, take, false, 1.8), 0)
  close(lanePlaybackGain(t, original, false, 1.8), 0.75 * 0.5 * 0.5 * 0.5)
})
