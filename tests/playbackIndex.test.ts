import test from 'node:test'
import assert from 'node:assert/strict'
import { playbackIndex } from '../src/core/playbackIndex'
import { musicPlayback, musicPosition, nextAudio } from '../src/core/recordingPlayback'
import type { Music, Timeline } from '../src/core/types'

test('preview resumes obscured cues and preloads the top insert at a shared start', () => {
  const items = [
    { start: 2, end: 9 },
    { start: 3, end: 8 },
    { start: 2, end: 4 },
    { start: 5, end: 6 },
    { start: 8, end: 8 },
    { start: 12, end: 13 },
  ]
  const at = playbackIndex(items)
  assert.equal(at(1, true), 2)
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 8, 9, 12, 13, 8, 4].map((time) => at(time)),
    [-1, 2, 2, 1, 3, 1, 0, -1, 5, -1, 0, 1],
  )
  assert.equal(at(9, true), 5)
  assert.equal(at(13, true), -1)
  assert.equal(playbackIndex([])(0, true), -1)
  assert.equal(playbackIndex(items, 'first')(5), 0)
})

test('non-sequential seeks preserve original caption and transcript priorities across overlaps', () => {
  const items = Array.from({ length: 513 }, (_, i) => {
    const start = ((i * 397) % 240) / 4
    return { start, end: start + ((i % 20) + 1) / 4 }
  })
  const snapshot = structuredClone(items)
  const last = playbackIndex(items)
  const first = playbackIndex(items, 'first')
  for (let i = 0; i < 600; i++) {
    const time = ((i * 593) % 600) / 8
    const active = (item: { start: number; end: number }) => item.start <= time && time < item.end
    assert.equal(first(time), items.findIndex(active))
    assert.equal(last(time), items.findLastIndex(active))
  }
  assert.deepEqual(items, snapshot)
})

test('consecutive frames reuse the cursor and backward seeks read logarithmically many ends', () => {
  let reads = 0
  const items = Array.from({ length: 10000 }, (_, start) => ({
    start,
    get end() {
      reads++
      return start + 0.75
    },
  }))
  const at = playbackIndex(items)
  assert.equal(at(9999.5), 9999)
  reads = 0
  assert.equal(at(123.5), 123)
  assert.ok(reads < 20)
  reads = 0
  for (let i = 0; i < 30; i++) assert.equal(at(123.5 + i / 200), 123)
  assert.ok(reads <= 60)
  assert.equal(at(123.75), -1)
  assert.equal(at(123.75, true), 124)
  assert.equal(at(10000), -1)
  assert.equal(at(0), 0)
})

test('long preview lookup benchmark matches a linear scan including gaps and overlaps', (t) => {
  const items = Array.from({ length: 10000 }, (_, i) => ({
    start: i * 2,
    end: i * 2 + (i % 7 === 0 ? 3 : 1.5),
  }))
  const times = Array.from({ length: 5000 }, (_, i) => ((i * 7919) % 80000) / 4)
  const start = performance.now()
  const at = playbackIndex(items)
  const built = performance.now()
  const results = times.map((time) => at(time))
  const queried = performance.now()
  const expected = times.map((time) => items.findLastIndex((c) => time >= c.start && time < c.end))
  const scanned = performance.now()
  assert.deepEqual(results, expected)
  t.diagnostic(
    `10000 spans, 5000 seeks: build ${(built - start).toFixed(2)} ms, lookup ${(queried - built).toFixed(2)} ms, scan ${(scanned - queried).toFixed(2)} ms`,
  )
})

test('music decoder count follows overlap, with a spare for changing songs and independent looping', () => {
  const music: Music[] = Array.from({ length: 10000 }, (_, i) => ({
    id: String(i),
    assetId: 'song',
    start: i,
    end: i + 1,
    volume: 0.25,
  }))
  const timeline: Timeline = { music, clips: [], captions: [], duration: 10000, sourceDuration: 10000 }
  assert.equal(musicPlayback(timeline).length, 1)
  music.forEach((m, i) => {
    m.assetId += i % 3
  })
  const overlap = { ...music[0], id: 'mix', start: 15.5, end: 32, volume: 0.9, mediaOffset: 0.75 }
  music.push(overlap, { ...overlap, id: 'voice', detached: true })
  const channels = musicPlayback(timeline)
  assert.equal(channels.length, 3)
  assert.equal(channels.flat().length, 10001)
  for (const time of [0, 15.5, 31.75, 32, 9999.5, 10000, 16, 3]) {
    const live = (m: Music) => m && !m.detached && m.start <= time && time < m.end
    assert.deepEqual(channels.map((row) => row[nextAudio(row, time)]).filter(live), music.filter(live))
  }
  assert.equal(musicPosition(overlap, 15.5, 2), 0.75)
  assert.equal(musicPosition(overlap, 16.75, 2), 0)
  assert.equal(musicPosition(overlap, 30, 2), 1.25)
})
