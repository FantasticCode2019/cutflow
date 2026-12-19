import type { Asset, Clip, Music, Timeline } from './types'

// Adjacent cuts can share one decoder. Two overlapping shots need separate
// decoders even when they reference the same recording and operation ID.
export function audioLanes(tracks: Music[]) {
  const lanes: Music[][] = []
  for (const take of tracks.toSorted((a, b) => a.start - b.start)) {
    const lane = lanes.find((row) => row.at(-1)!.end <= take.start + 1e-8)
    if (lane) lane.push(take)
    else lanes.push([take])
  }
  return lanes
}

// The video preview switches pictures at the midpoint of a transition.
// Play the other shot's source sound independently so a single-sided
// detachment still has two complete, complementary fades.
export function recordingPlayback(t: Timeline, assets: Map<string, Asset>) {
  const tracks = t.music.filter((m) => m.detached)
  const separate = new Set<Clip>()
  const transitions = t.transitions ?? []
  if (tracks.length && transitions.length) {
    for (const clip of t.clips) {
      if (!clip.volume || !assets.get(clip.assetId)?.hasAudio) continue
      const i = nextAudio(transitions, clip.start)
      if (i === transitions.length || transitions[i].start >= clip.end) continue
      separate.add(clip)
      tracks.push({
        id: 'original-' + clip.sourceStart,
        start: clip.start,
        end: clip.end,
        assetId: clip.assetId,
        sourceStart: clip.sourceStart,
        mediaOffset: clip.in,
        speed: clip.speed,
        volume: clip.volume,
      })
    }
  }
  return { separate, lanes: audioLanes(tracks) }
}

// A disjoint lane has monotonically increasing ends. In gaps, return the
// upcoming take for preloading without scanning a long speech recording.
export function nextAudio(lane: { end: number }[], time: number) {
  let lo = 0,
    hi = lane.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (lane[mid].end <= time) lo = mid + 1
    else hi = mid
  }
  return lo
}
