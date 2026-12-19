import { nextAudio } from './recordingPlayback'
import { clipAt } from './timeline'
import type { Overlay, Timeline } from './types'

// The raw image precedes framing, zoom and keyframes. Only share a decoder
// when the entire layer uses the same file-local clock. Never approximate
// equality by frame number: the source may have variable frame intervals.
function followsMain(t: Timeline, layer: Overlay) {
  const clip = t.clips[clipAt(t, layer.start)]
  const overlap = t.transitions?.[nextAudio(t.transitions, layer.start)]
  return (
    clip &&
    clip.assetId === layer.assetId &&
    clip.speed === 1 &&
    clip.videoIn === undefined &&
    clip.start <= layer.start &&
    clip.end >= layer.end &&
    Math.abs(clip.in + (layer.start - clip.start) - (layer.mediaOffset ?? 0)) < 1e-8 &&
    (!overlap || overlap.start >= layer.end)
  )
}

// Zero denotes the main track. Entries without a source own their decoder.
// The first matching layer is always an owner, so there are no mirror chains.
export function layerSources(t: Timeline) {
  const owners = new Map<string, number>()
  const shared = new Map<Overlay, number>()
  for (const o of t.overlays ?? []) {
    if (!o.layer) continue
    if (followsMain(t, o)) {
      shared.set(o, 0)
      continue
    }
    const key = JSON.stringify([o.assetId, o.start, o.end, o.mediaOffset ?? 0])
    const owner = owners.get(key)
    if (owner === undefined) owners.set(key, o.layer.track)
    else shared.set(o, owner)
  }
  return shared
}
