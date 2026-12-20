import { recordingGain } from './detach'
import { mixGain } from './mixer'
import type { Asset, Clip, Music, Timeline } from './types'

export function clipPlaybackGain(t: Timeline, clip: Clip, time: number) {
  return clip.volume * mixGain(t.mixer, 'sound', time)
}

// A non-looping decoder can alternate between a detached recording and the
// original sound of an overlapping shot. Route the active take on each tick.
export function lanePlaybackGain(t: Timeline, take: Music, loop: boolean, time: number) {
  if (loop) return take.volume * mixGain(t.mixer, 'music', time)
  return recordingGain(t, take, time) * mixGain(t.mixer, take.detached ? 'recording' : 'sound', time)
}

// Adjacent cuts can share one decoder. Two overlapping shots need separate
// decoders even when they reference the same recording and operation ID.
export function audioLanes(tracks: Music[], tolerance = 1e-8) {
  const lanes: Music[][] = []
  for (const take of tracks.toSorted((a, b) => a.start - b.start)) {
    const lane = lanes.find((row) => row.at(-1)!.end <= take.start + tolerance)
    if (lane) lane.push(take)
    else lanes.push([take])
  }
  return lanes
}

// A bed loops on the output clock. Reuse a decoder across edits of the
// same song and preload the next different song on a second decoder.
export function musicPlayback(t: Timeline) {
  const lanes = audioLanes(
    t.music.filter((m) => !m.detached),
    0,
  )
  return lanes.flatMap((takes) => {
    const channels: Music[][] = [[], []]
    let channel = 0
    for (const take of takes) {
      const previous = channels[channel].at(-1)
      if (previous && previous.assetId !== take.assetId) channel = 1 - channel
      channels[channel].push(take)
    }
    return channels.filter((row) => row.length)
  })
}

export function musicPosition(take: Music, time: number, duration: number) {
  return (Math.max(0, time - take.start) + (take.mediaOffset ?? 0)) % duration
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
