import assert from 'node:assert/strict'
import test from 'node:test'
import { layerSources } from '../src/core/layerPlayback'
import type { Clip, Overlay, Timeline } from '../src/core/types'
import { PreviewFrames } from '../src/ui/previewFrames'

function layer(track: number, changes: Partial<Overlay> = {}): Overlay {
  return {
    id: 'layer-' + track,
    assetId: 'a',
    start: 0,
    end: 3,
    layer: { track, x: 20 * track, y: 25, rotation: track * 15, opacity: 30 + track, scale: 52 },
    ...changes,
  }
}

function clip(changes: Partial<Clip> = {}): Clip {
  return {
    assetId: 'a',
    in: 0,
    out: 4,
    start: 0,
    end: 4,
    sourceStart: 0,
    sourceEnd: 4,
    speed: 1,
    zoom: 1,
    volume: 1,
    opIds: [],
    ...changes,
  }
}

function timeline(overlays: Overlay[], clips = [clip()]): Timeline {
  return { duration: clips.at(-1)!.end, sourceDuration: 8, music: [], captions: [], clips, overlays }
}

test('layers share the untransformed main frame only for the same local source clock', () => {
  const shots = [
    layer(1),
    layer(2, { start: 0.5, mediaOffset: 0.5 }),
    layer(3, { start: 1, mediaOffset: 1.0005 }),
    layer(4, { assetId: 'b' }),
  ]
  const sources = layerSources(timeline(shots, [clip({ zoom: 1.3, motion: 1.1 })]))
  assert.deepEqual(
    [...sources],
    [
      [shots[0], 0],
      [shots[1], 0],
    ],
  )
  const trimmed = layer(1, { start: 5, end: 7, mediaOffset: 3 })
  const second = clip({ in: 2, out: 6, start: 4, end: 8, sourceStart: 4, sourceEnd: 8 })
  assert.equal(layerSources(timeline([trimmed], [clip(), second])).get(trimmed), 0)
})

test('cuts, offsets, speed and an explicitly sliced video clock stay independent', () => {
  const shot = layer(1)
  for (const change of [{ end: 2.99 }, { in: 1 }, { videoIn: 0.012 }, { speed: 1.0001 }, { speed: 0.5 }])
    assert.equal(layerSources(timeline([shot], [clip(change)])).size, 0)
  assert.equal(layerSources(timeline([layer(1, { layer: undefined })])).size, 0)
  const a = layer(1, { end: 3.1 })
  const b = layer(2, { end: 3 })
  const t = timeline([a, b], [clip(), clip({ start: 3, end: 7, assetId: 'b' })])
  t.transitions = [{ id: 'fade', index: 1, start: 3, end: 4, style: 'fade', duration: 1 }]
  assert.deepEqual([...layerSources(t)], [[b, 0]])
})

test('duplicate inserts on a different clock share a single direct owner and never form a chain', () => {
  const shots = [1, 2, 3, 4].map((i) => layer(i, { assetId: 'b', mediaOffset: 2 }))
  assert.deepEqual(
    [...layerSources(timeline(shots))],
    shots.slice(1).map((s) => [s, 1]),
  )
  shots[1].end -= 0.1
  shots[2].start += 0.1
  shots[3].mediaOffset = 2.0001
  assert.equal(layerSources(timeline(shots)).size, 0)
})

function video() {
  let index = 0
  const pending = new Map<number, () => void>()
  const element = Object.assign(new EventTarget(), {
    src: 'cutmedia://local/asset',
    currentSrc: 'cutmedia://local/asset',
    seeking: false,
    readyState: 2,
    requestVideoFrameCallback(cb: () => void) {
      pending.set(++index, cb)
      return index
    },
    cancelVideoFrameCallback(id: number) {
      pending.delete(id)
    },
  })
  const present = () => {
    assert.equal(pending.size, 1)
    const [id, cb] = [...pending][0]
    pending.delete(id)
    cb()
  }
  return { element, source: element as unknown as HTMLVideoElement, pending, present }
}

test('one callback distributes frames, pauses on seek and releases the last subscriber', () => {
  const stream = new PreviewFrames()
  const v = video()
  stream.setSource(v.source)
  assert.equal(v.pending.size, 0)
  const paints: string[] = []
  const first = stream.subscribe(() => paints.push('top'))
  const second = stream.subscribe(() => paints.push('bottom'))
  assert.deepEqual(paints, ['top', 'bottom'])
  v.element.seeking = true
  v.present()
  assert.equal(paints.length, 2)
  v.element.seeking = false
  v.element.dispatchEvent(new Event('seeked'))
  assert.equal(paints.length, 4)
  first()
  v.present()
  assert.equal(paints.at(-1), 'bottom')
  second()
  assert.equal(v.pending.size, 0)
  v.element.dispatchEvent(new Event('loadeddata'))
  assert.equal(paints.length, 5)
})

test('changing the front decoder rejects stale frames, including a delayed previous callback', () => {
  const feed = new PreviewFrames()
  const a = video(),
    b = video()
  const seen: HTMLVideoElement[] = []
  const stop = feed.subscribe((v) => seen.push(v))
  a.element.readyState = 1
  feed.setSource(a.source)
  a.present()
  assert.equal(seen.length, 0)
  a.element.readyState = 2
  a.element.dispatchEvent(new Event('loadeddata'))
  const stale = [...a.pending.values()][0]
  b.element.currentSrc = ''
  feed.setSource(b.source)
  assert.equal(a.pending.size, 0)
  a.element.dispatchEvent(new Event('seeked'))
  stale()
  assert.equal(a.pending.size, 0)
  assert.deepEqual(seen, [a.source])
  b.element.currentSrc = b.element.src
  b.present()
  feed.setSource()
  assert.equal(b.pending.size, 0)
  assert.deepEqual(seen, [a.source, b.source])
  stop()
})
