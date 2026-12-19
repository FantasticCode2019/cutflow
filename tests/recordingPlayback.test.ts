import test from 'node:test'
import assert from 'node:assert/strict'
import { audioLanes, nextAudio, recordingPlayback } from '../src/core/recordingPlayback'
import { checkProject, blank } from '../src/core/document'
import { detachAudio, recordingGain } from '../src/core/detach'
import type { Asset, Music, Project } from '../src/core/types'

const source: Asset = {
  id: 'clip',
  name: 'clip',
  path: 'clip.mp4',
  url: '',
  kind: 'video',
  hasAudio: true,
  width: 320,
  height: 180,
  duration: 4,
  fps: 30,
}
const voice: Asset = { ...source, id: 'voice', kind: 'audio', recording: true }
const assets = new Map([source, voice].map((a) => [a.id, a]))

test('speech cuts share a preview decoder, gaps preload and overlaps have independent lanes', () => {
  const take: Music = { id: 'one', assetId: voice.id, volume: 1, detached: true, start: 0, end: 1 }
  const edits = Array.from({ length: 1000 }, (_, i) => ({ ...take, start: i, end: i + 1 }))
  const lanes = audioLanes(edits.toReversed())
  assert.equal(lanes.length, 1)
  assert.equal(nextAudio(lanes[0], 500), 500)
  assert.equal(nextAudio(lanes[0], 1000), 1000)
  const joined = audioLanes([
    ...edits,
    { ...take, start: 9.8, end: 10.5 },
    { ...take, start: 20.7, end: 21.3 },
  ])
  assert.equal(joined.length, 2)
  assert.equal(nextAudio(joined[1], 15), 1)
  assert.equal(nextAudio(joined[1], 21), 1)
  assert.equal(nextAudio(joined[1], 21.3), 2)
})

test('single and double detachments give complementary audio fades even when the preview picture switches shots', () => {
  let p: Project = {
    ...blank(),
    assets: [source, voice],
    sequence: [source.id, source.id],
    operations: [
      { id: 'fast', kind: 'speed', start: 0, end: 4, value: 2, status: 'applied' },
      { id: 'slow', kind: 'speed', start: 4, end: 8, value: 0.5, status: 'applied' },
      {
        id: 'join',
        kind: 'effect',
        effect: 'transition',
        params: { style: 'fade', duration: 0.4 },
        start: 0,
        end: 8,
        status: 'applied',
      },
    ],
  }
  let t = checkProject(p)
  assert.equal(recordingPlayback(t, assets).lanes.length, 0)
  for (const i of [0, 1]) {
    p = { ...p, operations: [...p.operations, ...detachAudio(p, t, t.clips[i], voice)] }
    t = checkProject(p)
    const { lanes, separate } = recordingPlayback(t, assets)
    assert.deepEqual([...separate], i === 0 ? [t.clips[1]] : [])
    assert.equal(lanes.length, 2)
    assert.deepEqual(
      lanes.map(([s]) => s.speed),
      [2, 0.5],
    )
    for (const time of [1.61, 1.75, 1.8, 1.94, 1.999]) {
      const gains = lanes.map(([s]) => recordingGain(t, s, time))
      assert.ok(Math.abs(gains[0] + gains[1] - 1) < 1e-7)
      assert.ok(Math.abs(gains[0] - (2 - time) / 0.4) < 1e-7)
    }
  }
  assert.equal(audioLanes(t.music).length, 2)
})
