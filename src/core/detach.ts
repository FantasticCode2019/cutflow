import type { Asset, Clip, Music, Operation, Project, Timeline } from './types'

const epsilon = 1e-8

// The two halves of a crossfade overlap in the movie but not on the source
// sequence. No recording may cover the same retained source samples twice.
const sourceEnd = (m: Music) => m.sourceStart! + (m.end - m.start) * (m.speed ?? 1)

export function checkRecordings(t: Timeline) {
  const recordings = t.music.filter((m) => m.detached && !m.floating)
  const overlap = !!t.transitions?.length
  if (overlap && recordings.some((m) => !Number.isFinite(m.sourceStart)))
    throw Error('交叠转场中的分离音轨缺少原片时间')
  const start = (m: Music) => (overlap ? m.sourceStart! : m.start)
  const end = (m: Music) => (overlap ? sourceEnd(m) : m.end)
  recordings.sort((a, b) => start(a) - start(b))
  if (recordings.some((track, i) => i > 0 && start(track) < end(recordings[i - 1]) - epsilon))
    throw Error('同一片段有多条分离音轨，请先停用重复的分离音频')
  return recordings
}

// Split continuous recordings at decoder boundaries only for rendering.
// Each piece enters the same tempo and crossfade filters as its source clip.
export function recordingsByClip(t: Timeline) {
  const sections = new Map<number, Music[]>()
  const tracks = checkRecordings(t)
  if (!tracks.length) return sections
  const overlap = !!t.transitions?.length
  let first = 0
  for (const [i, c] of t.clips.entries()) {
    const left = overlap ? c.sourceStart : c.start
    const right = overlap ? c.sourceEnd : c.end
    while (
      first < tracks.length &&
      (overlap ? sourceEnd(tracks[first]) : tracks[first].end) <= left + epsilon
    )
      first++
    for (let j = first; j < tracks.length; j++) {
      const track = tracks[j]
      if ((overlap ? track.sourceStart! : track.start) >= right - epsilon) break
      const start = Math.max(c.start, track.start)
      const end = Math.min(c.end, track.end)
      if (end - start <= epsilon) continue
      const lead = (start - track.start) * (track.speed ?? 1)
      const parts = sections.get(i) ?? []
      parts.push({
        ...track,
        start,
        end,
        sourceStart: c.sourceStart + (start - c.start) * c.speed,
        mediaOffset: (track.mediaOffset ?? 0) + lead,
      })
      sections.set(i, parts)
    }
  }
  return sections
}

/** Live preview uses the same linear gain as FFmpeg's acrossfade=...:c1=tri:c2=tri. */
export function recordingGain(t: Timeline, track: Music, time: number): number {
  if (time < track.start || time >= track.end) return 0
  const transitions = t.transitions
  if (track.floating || !transitions?.length || track.sourceStart === undefined) return track.volume
  let lo = 0,
    hi = transitions.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (transitions[mid].end > time) hi = mid
    else lo = mid + 1
  }
  const tr = transitions[lo]
  if (!tr || time < tr.start) return track.volume
  const gain = (time - tr.start) / tr.duration
  const incoming = track.sourceStart >= t.clips[tr.index].sourceStart - epsilon
  return track.volume * Math.min(1, Math.max(0, incoming ? gain : 1 - gain))
}

export function checkDetach(p: Project, t: Timeline, clip: Clip): Asset {
  const asset = p.assets.find((a) => a.id === clip.assetId)
  if (!asset || asset.kind !== 'video' || asset.still || !asset.hasAudio)
    throw Error('请选择含原声的视频片段')
  if (
    t.music.some(
      (track) =>
        track.detached &&
        (track.sourceStart === undefined
          ? track.start < clip.end - epsilon && track.end > clip.start + epsilon
          : track.sourceStart < clip.sourceEnd - epsilon && sourceEnd(track) > clip.sourceStart + epsilon),
    )
  )
    throw Error('此片段已分离音频，请先移除原有分离音轨')
  if (!(clip.volume > 0)) throw Error('此片段已静音，请先恢复原声音量')
  // A source may occur multiple times. Check the actual selection again
  // after extraction, before muting anything in the current timeline.
  if (
    !t.clips.some(
      (c) =>
        c.assetId === clip.assetId &&
        c.sourceStart === clip.sourceStart &&
        c.sourceEnd === clip.sourceEnd &&
        c.in === clip.in &&
        c.out === clip.out &&
        c.start === clip.start &&
        c.end === clip.end &&
        c.speed === clip.speed &&
        c.volume === clip.volume,
    )
  )
    throw Error('时间线已变化，请重新选择要分离的片段')
  return asset
}

export function detachAudio(p: Project, t: Timeline, clip: Clip, audio: Asset): Operation[] {
  const video = checkDetach(p, t, clip)
  if (
    audio.kind !== 'audio' ||
    !audio.hasAudio ||
    !Number.isFinite(audio.duration) ||
    Math.abs(audio.duration - video.duration) > 0.001 ||
    clip.in >= audio.duration
  )
    throw Error('分离的音频与原片时长不匹配，请重新提取')
  const range = {
    batchId: crypto.randomUUID(),
    prompt: '音画分离',
    status: 'applied' as const,
    start: clip.sourceStart,
    end: clip.sourceEnd,
  }
  return [
    { ...range, id: crypto.randomUUID(), kind: 'volume', value: 0 },
    {
      ...range,
      id: crypto.randomUUID(),
      kind: 'music',
      assetId: audio.id,
      detached: true,
      mediaOffset: clip.in,
      value: clip.volume,
    },
  ]
}
