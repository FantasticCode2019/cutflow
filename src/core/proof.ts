import { sliceMixer } from './mixer'
import { editFps } from './editClock'
import { graphicCues } from './graphics'
import type { Timeline } from './types'
import { transitionFps as fps } from './transitions'

export type ProofStats = {
  start: number
  end: number
  parts: number
  reused: number
  hit: boolean
  continuous: boolean
}
export type ProofInfo = ProofStats & { url: string }
type Span = { start: number; end: number }
type FrameRange = { fromFrame: number; toFrame: number }
type Part = { timeline: Timeline; window: FrameRange; frames: number }
const segment = 10 * fps
const localEffects = new Set([
  'color',
  'grade',
  'lut',
  'blur',
  'mosaic',
  'graphic',
  'subtitle',
  'camera',
  'pip',
  'key',
])

export function isLocalVideoEffect(id?: string) {
  return localEffects.has(id ?? '')
}

function proofWindow(t: Timeline, selection?: [number, number]) {
  const rate = editFps(t.fps)
  const total = Math.round(t.duration * rate)
  if (!Number.isSafeInteger(total) || total < 1) throw Error('视频不足一帧，无法合成预览')
  if (selection === undefined) return { fromFrame: 0, toFrame: total }
  if (
    !Array.isArray(selection) ||
    selection.length !== 2 ||
    !selection.every(Number.isFinite) ||
    selection[0] < 0 ||
    selection[1] > t.duration + 1e-6 ||
    selection[0] >= selection[1]
  )
    throw Error('预览选区无效，请重新选择')
  const fromFrame = Math.min(total - 1, Math.floor(selection[0] * rate + 1e-7))
  const toFrame = Math.min(total, Math.max(fromFrame + 1, Math.ceil(selection[1] * rate - 1e-7)))
  return { fromFrame, toFrame }
}

// Keep both shots of a transition, complete tempo filters and the original
// start of each animation. Merge overlapping guards before choosing cuts.
export function renderGuards(t: Timeline, total: number, rate = fps) {
  const floorFrame = (seconds: number) => Math.floor(seconds * rate + 1e-7)
  const ceilFrame = (seconds: number) => Math.ceil(seconds * rate - 1e-7)
  const spans: FrameRange[] = []
  function protect(span: Span, padding = 0) {
    spans.push({
      fromFrame: Math.max(0, floorFrame(span.start) - padding),
      toFrame: Math.min(total, ceilFrame(span.end) + padding),
    })
  }
  for (const tr of t.transitions ?? []) protect(tr, 1)
  for (const fade of t.fades ?? []) protect(fade)
  for (const clip of t.clips) if (clip.speed !== 1) protect(clip)
  for (const take of t.music) if (take.floating && (take.speed ?? 1) !== 1) protect(take)
  for (const effect of t.effects ?? []) if (effect.assetId) protect(effect)
  // captionTrack samples the nine poses at the chosen output rate, starting
  // on the first frame at or after the cue, including off-grid entrances.
  const intro = Math.ceil((9 * rate) / 30) / rate
  for (const cue of t.captions)
    if (cue.emphasis) protect({ start: cue.start, end: Math.min(cue.end, cue.start + intro) })
  const result: FrameRange[] = []
  for (const span of spans.sort((a, b) => a.fromFrame - b.fromFrame)) {
    const last = result.at(-1)
    if (last && last.toFrame > span.fromFrame) last.toFrame = Math.max(last.toFrame, span.toFrame)
    else result.push(span)
  }
  return result
}

// Start at an exact frame and, when mixing, an exact audio sample. Preserve
// the original phase of media, motion and pre-rendered graphic bitmap keys.
export function sliceTimeline(
  t: Timeline,
  first: number,
  after: number,
  fps = 30,
  videoOnly = false,
): Timeline {
  const from = first / fps,
    to = after === Math.round(t.duration * fps) ? t.duration : after / fps
  if (!first && to === t.duration) return t
  // Subtraction can turn an exact half frame into a value just below it,
  // e.g. (10.35 - 10) * 30. Match the full render's frame and sample indices.
  // Video-only segments can start between samples, e.g. at 30000/1001.
  // A sample rounding correction there would undo a half-frame video tie.
  const rates = videoOnly ? [fps] : [fps, 48_000]
  const rebase = (time: number) => {
    const local = time - from
    for (const rate of rates) {
      const delta = Math.round(time * rate) - Math.round(first * (rate / fps)) - Math.round(local * rate)
      if (delta) return local + delta * 1e-10
    }
    return local
  }
  const overlaps = (span: Span) => span.end > from + 1e-9 && span.start < to - 1e-9
  const local = <T extends Span>(span: T) => ({
    ...span,
    start: Math.max(0, rebase(span.start)),
    end: rebase(Math.min(span.end, to)),
  })
  const layer = <T extends Span & { mediaOffset?: number }>(span: T) => ({
    ...local(span),
    mediaOffset: (span.mediaOffset ?? 0) + Math.max(0, from - span.start),
  })
  const shift = (span: Span) => ({ start: rebase(span.start), end: rebase(span.end) })
  const index = t.clips.findIndex(overlaps)
  const clips = t.clips.filter(overlaps).map((c) => {
    const lead = Math.max(0, from - c.start) * c.speed
    const tail = Math.max(0, c.end - to) * c.speed
    // The video frame clock and audio sample clock round a fractional
    // edit independently. Carry the original video phase into a new GOP.
    const videoIn =
      lead > 0 ? (c.videoIn ?? c.in) + ((first - Math.round(c.start * fps)) * c.speed) / fps : c.videoIn
    return {
      ...local(c),
      in: c.in + lead,
      out: c.out - tail,
      videoIn,
      sourceStart: c.sourceStart + lead,
      sourceEnd: c.sourceEnd - tail,
      motionRange: c.motion ? shift(c.motionRange ?? c) : undefined,
    }
  })
  return {
    fps: t.fps,
    ...(t.mixer && { mixer: sliceMixer(t.mixer, from, to) }),
    duration: rebase(to),
    sourceDuration: t.sourceDuration,
    clips,
    transitions: t.transitions?.filter(overlaps).map((tr) => ({ ...local(tr), index: tr.index - index })),
    fades: t.fades?.filter(overlaps).map(local),
    captions: t.captions
      .filter(overlaps)
      .map((c) => ({ ...local(c), emphasis: c.emphasis && c.start >= from - 1e-9 })),
    // Bitmap keys refer to the original project clock even after rebasing.
    graphicWindows: graphicCues(t).filter(overlaps).map(local),
    music: t.music.filter(overlaps).map((m) => {
      if (!m.detached) return layer(m)
      const lead = Math.max(0, from - m.start) * (m.speed ?? 1)
      return {
        ...local(m),
        sourceStart: m.sourceStart === undefined ? undefined : m.sourceStart + lead,
        mediaOffset: (m.mediaOffset ?? 0) + lead,
      }
    }),
    overlays: t.overlays?.filter(overlaps).map(layer),
    effects: t.effects?.filter(overlaps).map((o) => {
      const effect = local(o)
      if (o.tracking && o.start < from)
        effect.tracking = { ...o.tracking, offset: (o.tracking.offset ?? 0) + from - o.start }
      if (o.assetId && o.start < from && typeof o.params?.offset === 'number')
        effect.params = { ...o.params, offset: o.params.offset + (from - o.start) }
      return effect
    }),
  }
}

export function proofPlan(
  t: Timeline,
  selection?: [number, number],
  template: { lufs?: number; wave?: boolean } = {},
) {
  // The segmented muxer uses 1,600 audio samples per 30 fps frame.
  // Other project rates, including fractional NTSC, use a single pass so
  // the sample rounding phase never restarts at a cache boundary.
  if (t.fps !== undefined && t.fps !== fps) {
    const window = proofWindow(t, selection)
    return {
      ...window,
      continuous: true,
      parts: [{ timeline: t, window, frames: window.toFrame - window.fromFrame }],
      imageRange: [0, t.duration] as [number, number],
    }
  }
  const { fromFrame, toFrame } = proofWindow(t, selection)
  const total = Math.round(t.duration * fps)
  const frames = toFrame - fromFrame
  // Unknown filters default to full context. Temporal denoising, ducking,
  // normalization and waveform generation cannot restart on a cache edge.
  const continuous = !!(
    template.lufs ||
    template.wave ||
    t.effects?.some((o) => !isLocalVideoEffect(o.effect))
  )
  if (continuous || frames > segment * 360) {
    return {
      fromFrame,
      toFrame,
      continuous: true,
      parts: [{ timeline: t, window: { fromFrame, toFrame }, frames }],
      imageRange: [0, t.duration] as [number, number],
    }
  }
  const protectedRanges = renderGuards(t, total)
  const inside = (frame: number) => protectedRanges.find((r) => r.fromFrame < frame && frame < r.toFrame)
  const first = inside(fromFrame)?.fromFrame ?? fromFrame
  const after = inside(toFrame)?.toFrame ?? toFrame
  const parts: Part[] = []
  for (let start = first; start < after;) {
    const next = (Math.floor(start / segment) + 1) * segment
    const end = Math.min(after, inside(next)?.toFrame ?? next)
    const a = Math.max(start, fromFrame),
      b = Math.min(end, toFrame)
    if (b > a)
      parts.push({
        timeline: sliceTimeline(t, start, end, fps),
        frames: b - a,
        window: { fromFrame: a - start, toFrame: b - start },
      })
    start = end
  }
  return {
    fromFrame,
    toFrame,
    continuous: false,
    parts,
    imageRange: [first / fps, after === total ? t.duration : after / fps] as [number, number],
  }
}
