import type { Timeline } from './types'

// Keep the original clip index even when an overlapping transition makes
// the next shot start before the last volume/speed edit of its neighbour.
export function dropPoints(t: Timeline) {
  const points = t.clips.map(({ start }, before) => ({ time: start, before }))
  points.push({ time: t.duration, before: t.clips.length })
  return points.sort((a, b) => a.time - b.time)
}

export function nearestDrop(points: ReturnType<typeof dropPoints>, time: number) {
  let lo = 0
  let hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (points[mid].time < time) lo = mid + 1
    else hi = mid
  }
  const left = points[lo - 1]
  const right = points[lo]
  return !right || (left && time - left.time <= right.time - time) ? left : right
}

// Both sides of the source clip describe its existing position.
export function changesOrder(from: number, before: number) {
  return before !== from && before !== from + 1
}

// CSS pixels per second. A stationary pointer near either edge keeps
// scrolling without relying on the browser's native dragover frequency.
export function scrollSpeed(x: number, width: number) {
  if (x < 0 || x > width || width <= 0) return 0
  const edge = Math.min(48, width / 2)
  const strength = 1 - Math.min(x, width - x) / edge
  if (strength <= 0) return 0
  return (x < edge ? -1 : 1) * (60 + 780 * strength ** 2)
}
