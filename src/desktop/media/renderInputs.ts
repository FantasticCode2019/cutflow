import { frameClock, type FrameClock } from '../../core/encoding'
import { exportWindow } from '../../core/exportRange'
import { sliceTimeline } from '../../core/proof'
import type { Asset, Timeline } from '../../core/types'
import { HZ } from './format'
import { audibleBus } from './mixEnvelope'

type Window = { fromFrame: number; toFrame: number }

export function requireOnline(assets: Asset[], scope: string) {
  const missing = assets.filter((a) => a.offline)
  if (missing.length)
    throw Error(scope + '使用了离线素材，请先重新连接 · ' + missing.map((a) => a.name).join('、'))
}

function ids(t: Timeline) {
  const used = new Set<string>()
  for (const list of [t.clips, t.music, t.overlays, t.effects]) {
    for (const item of list ?? []) if (item.assetId) used.add(item.assetId)
  }
  return used
}

// The output frame clock and the 48 kHz sample clock must agree after rebasing,
// including at NTSC rates. At most one second of clock alignment is necessary.
function originFrame(t: Timeline, start: number, clock: FrameClock, window: Window) {
  let from = Math.min(start, window.fromFrame / clock.fps)
  for (const cue of t.captions) {
    if (cue.emphasis && clock.first(cue.start) + Math.ceil(0.3 * clock.fps) > window.fromFrame)
      from = Math.min(from, cue.start)
  }
  const frame = Math.floor(from * clock.fps + 1e-7)
  // Integer rates align after at most 60 frames. NTSC needs at most five.
  let step = 1
  while (Math.abs((step * HZ) / clock.fps - Math.round((step * HZ) / clock.fps)) > 1e-7) step++
  return frame - (frame % step)
}

// Resolve dependencies on the compiled timeline, never on raw operations.
// Online projects keep the full filter history. If a shot is missing, remove
// the disconnected prefix/suffix before allocating any decoder or probing a file.
export function renderInputs(assets: Asset[], t: Timeline, clock: FrameClock, window?: Window) {
  // Use the same decoder set for file checks, proof fingerprints and output.
  // A silent original still supplies the main picture.
  const recording = audibleBus(t.mixer, 'recording')
  const music = audibleBus(t.mixer, 'music')
  if (!recording || !music) t = { ...t, music: t.music.filter((m) => (m.detached ? recording : music)) }
  const offline = new Set(assets.filter((a) => a.offline).map((a) => a.id))
  const full = ids(t)
  if (![...full].some((id) => offline.has(id))) return { timeline: t, ids: full, origin: 0 }

  const from = window?.fromFrame ?? 0
  const to = window?.toFrame ?? clock.frame(t.duration)
  const first = Math.round((from * HZ) / clock.fps)
  const after = window ? Math.round((to * HZ) / clock.fps) : Math.round(t.duration * HZ)
  const audio = (start: number, end: number) =>
    Math.max(first, Math.round(start * HZ)) < Math.min(after, Math.round(end * HZ))
  const visible = (start: number, end: number) =>
    Math.max(from, clock.first(start)) < Math.min(to, clock.first(end))
  const shot = ({ start, end }: { start: number; end: number }) =>
    Math.max(from, clock.frame(start)) < Math.min(to, clock.frame(end)) || audio(start, end)
  const crop = window && t.clips.some((c) => offline.has(c.assetId))
  let firstClip = crop ? t.clips.findIndex(shot) : 0
  let lastClip = crop ? t.clips.findLastIndex(shot) : t.clips.length - 1
  if (firstClip < 0) throw Error('选区没有可导出的视频')
  // A volume or speed edit may split either side inside the overlap. Keep
  // the entire blend so its first sample and xfade phase stay unchanged.
  if (crop)
    for (const tr of t.transitions ?? []) {
      if (!shot(tr)) continue
      while (firstClip > 0 && t.clips[firstClip - 1].end > tr.start + 1e-9) firstClip--
      while (lastClip + 1 < t.clips.length && t.clips[lastClip + 1].start < tr.end - 1e-9) lastClip++
    }
  const clips = t.clips.slice(firstClip, lastClip + 1)
  const scoped: Timeline = {
    ...t,
    clips,
    transitions: t.transitions
      ?.filter((tr) => tr.index > firstClip && tr.index <= lastClip)
      .map((tr) => ({ ...tr, index: tr.index - firstClip })),
    music: t.music.filter((m) => m.volume > 0 && audio(m.start, m.end)),
    overlays: t.overlays?.filter(
      ({ start, end, layer }) =>
        visible(start, end) &&
        (!layer || (layer.keys ? layer.keys.some((k) => k.opacity ?? layer.opacity) : layer.opacity)),
    ),
    effects: t.effects?.filter((o) => !o.assetId || visible(o.start, o.end)),
  }
  const origin = window && firstClip ? originFrame(t, clips[0].start, clock, window) : 0
  const timeline = origin ? sliceTimeline(scoped, origin, clock.frame(t.duration), clock.fps) : scoped
  if (origin && timeline.music.length) {
    const durations = new Map(assets.map((a) => [a.id, a.duration]))
    // Seek only within a single loop, even for a bed spanning several hours.
    for (const track of timeline.music) {
      const length = durations.get(track.assetId)
      if (!track.detached && track.mediaOffset && length) track.mediaOffset %= length
    }
  }
  return { timeline, ids: ids(timeline), origin }
}

export function movieSources(assets: Asset[], timeline: Timeline, fps: number, selection?: [number, number]) {
  const window = selection === undefined ? undefined : exportWindow(timeline.duration, fps, selection)
  const scope = renderInputs(assets, timeline, frameClock(fps), window)
  const sources = assets.filter((a) => scope.ids.has(a.id))
  requireOnline(sources, selection ? '选区' : '全片')
  return sources
}
