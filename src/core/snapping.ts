import type { Timeline } from './types'

export type SnapPoint = { time: number; label: string }

// Use displayed times. Cuts, changes in speed, and overlapping transitions
// have already moved the corresponding edges on the output timeline.
export function snapPoints(t: Timeline): SnapPoint[] {
  if (t.duration <= 0) return []
  const labels = new Map<number, string>()
  const addCue = (cue: { start: number; end: number }) => {
    labels.set(cue.start, '字幕开始')
    labels.set(cue.end, '字幕结束')
  }
  t.captions.forEach(addCue)
  for (const op of t.effects ?? []) if (op.effect === 'subtitle') addCue(op)
  for (const c of t.clips) {
    labels.set(c.start, '切点')
    labels.set(c.end, '切点')
  }
  labels.set(0, '片头')
  labels.set(t.duration, '片尾')
  return Array.from(labels, ([time, label]) => ({ time, label })).sort((a, b) => a.time - b.time)
}

// A constant screen-space threshold keeps fine adjustments possible when
// zoomed in. A binary search avoids scanning every caption on every move.
export function nearestSnap(points: readonly SnapPoint[], time: number, pixelsPerSecond: number) {
  if (!(pixelsPerSecond > 0)) return
  let lo = 0,
    hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (points[mid].time < time) lo = mid + 1
    else hi = mid
  }
  const before = points[lo - 1],
    after = points[lo]
  const point = !after || (before && time - before.time <= after.time - time) ? before : after
  if (point && Math.abs(point.time - time) * pixelsPerSecond <= 6 + 1e-8) return point
}
