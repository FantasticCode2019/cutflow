import type { Cue, Operation, Timeline } from './types'

export const graphicStyles: Record<string, string> = {
  'lower-third': '人物姓名条',
  title: '标题卡',
  chapter: '章节标签',
  progress: '进度条',
  countdown: '倒计时',
  bug: '角标',
  sticker: '贴纸',
  hook: '开场钩子',
  meme: '上下梗图',
}
export const subtitleStyles: Record<string, string> = {
  slide: '滑入',
  fade: '淡入淡出',
  pop: '弹出',
  karaoke: '卡拉 OK 逐字高亮',
}

export const graphicPrefix = '@cutflow:graphics/'
const fps = 30
const firstFrame = (time: number) => Math.ceil(time * fps - 1e-7)
const currentFrame = (time: number) => Math.floor(time * fps + 1e-7)
export function countdownFrom(op: Operation) {
  const value = op.params?.from
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 60 ? value : 5
}
export function graphicStyle(op: Operation) {
  const style = op.params?.style
  if (op.kind !== 'effect' || op.status !== 'applied' || typeof style !== 'string') return
  const group =
    op.effect === 'graphic' ? graphicStyles : op.effect === 'subtitle' ? subtitleStyles : undefined
  if (group && Object.hasOwn(group, style)) return style
}

// A compiled Timeline is an immutable playback snapshot. Its sparse event
// list drives both preview repaint keys and the desktop FFconcat manifest.
const cache = new WeakMap<Timeline, Cue[]>()
export function graphicCues(t: Timeline): Cue[] {
  if (t.graphicWindows) return t.graphicWindows
  const existing = cache.get(t)
  if (existing) return existing
  const changes = new Map<number, number>()
  const change = (frame: number, delta = 0) => changes.set(frame, (changes.get(frame) ?? 0) + delta)
  for (const op of t.effects ?? []) {
    const style = graphicStyle(op)
    const first = firstFrame(op.start),
      after = firstFrame(op.end)
    const frames = after - first
    if (!style || !(frames > 0)) continue
    change(first, 1)
    change(after, -1)
    if (style === 'countdown') {
      const steps = countdownFrom(op) + 1
      for (let i = 0; i < steps; i++) change(first + Math.ceil((i * frames) / steps))
    } else if (style === 'progress' || style === 'hook' || style === 'karaoke') {
      // Sample both ends, never expand a multi-hour progress bar to video FPS.
      const steps = Math.min(frames - 1, style === 'karaoke' ? 60 : 96)
      for (let i = 1; i <= steps; i++) change(first + Math.round((i * (frames - 1)) / steps))
    } else {
      for (let i = 1; i <= 9 && i < frames; i++) change(first + i)
      for (let i = 1; i <= 6 && i < frames; i++) change(after - i)
    }
  }
  const cues: Cue[] = []
  let active = 0,
    start = 0
  for (const frame of [...changes.keys()].sort((a, b) => a - b)) {
    if (active > 0) cues.push({ id: graphicPrefix + start, start: start / fps, end: frame / fps, text: '' })
    active += changes.get(frame)!
    start = frame
  }
  cache.set(t, cues)
  return cues
}

function cueAt(t: Timeline, time: number) {
  const cues = graphicCues(t),
    at = currentFrame(time) / fps
  let lo = 0,
    hi = cues.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (cues[mid].end <= at) lo = mid + 1
    else hi = mid
  }
  return cues[lo]?.start <= at ? cues[lo] : undefined
}
export function graphicKey(t: Timeline, time: number) {
  return cueAt(t, time)?.id ?? ''
}

export function graphicLayers(t: Timeline, time: number) {
  const cue = cueAt(t, time)
  if (!cue) return []
  const frame = currentFrame(cue.start)
  return (t.effects ?? []).flatMap((op) => {
    const style = graphicStyle(op)
    const first = firstFrame(op.start),
      after = firstFrame(op.end)
    if (!style || frame < first || frame >= after) return []
    const frames = after - first,
      elapsed = frame - first
    // Keep even a single-frame cue visible.
    const enter = Math.min(1, (elapsed + 1) / Math.min(10, Math.ceil(frames / 2)))
    const exit = Math.min(1, (frames - elapsed) / Math.min(7, Math.ceil(frames / 2)))
    const progress = frames === 1 ? 1 : elapsed / (frames - 1)
    const from = countdownFrom(op)
    const count = from - Math.floor((elapsed * (from + 1)) / frames)
    return [{ style, text: op.text?.trim() ?? '', enter, exit, progress, count }]
  })
}
