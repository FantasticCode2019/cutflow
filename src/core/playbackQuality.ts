import { clipAt } from './timeline'
import type { Timeline } from './types'

export type PlaybackMode = 'auto' | 'smooth' | 'clear'
export type VideoSample = { source: string; frames: number; dropped: number }

// Sample decoder counters by element and source. A seek, replacement,
// dormant decoder or new stream must not inherit someone else's drops.
export function dropWindow(
  previous: Map<object, VideoSample>,
  current: Map<object, VideoSample>,
  streak = 0,
) {
  let frames = 0,
    drops = 0
  for (const [id, sample] of current) {
    const before = previous.get(id)
    if (!before || before.source !== sample.source) continue
    const count = sample.frames - before.frames
    const skipped = sample.dropped - before.dropped
    if (count <= 0 || skipped < 0 || skipped > count) continue
    frames += count
    drops += skipped
  }
  const rate = frames ? drops / frames : 0
  return { frames, drops, rate, streak: frames >= 12 && rate >= 0.03 ? streak + 1 : 0 }
}

// Limit work to the current shot, its successor and currently visible layers.
export function previewSources(t: Timeline, time: number) {
  const index = clipAt(t, time)
  const ids = new Set<string>()
  if (index >= 0) ids.add(t.clips[index].assetId)
  for (const layer of t.overlays ?? []) {
    if (time >= layer.start && time < layer.end) ids.add(layer.assetId)
  }
  if (t.clips[index + 1]) ids.add(t.clips[index + 1].assetId)
  return ids
}
