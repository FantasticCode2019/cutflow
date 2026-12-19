import { editFps } from './editClock'
import type { Clip, Timeline } from './types'
import { transitionFps } from './transitions'

export type TrimEdge = 'start' | 'end'
export const frame = 1 / transitionFps

// Re-evaluate at pointer-up. Never clamp an out-of-bounds release to a
// destructive edit, even when the user briefly had a valid range.
export function edgeTrim(
  t: Timeline,
  clip: Clip,
  edge: TrimEdge,
  time: number,
  deltaX: number,
): [number, number] | string {
  const frame = 1 / editFps(t.fps)
  const left = edge === 'start'
  const inward = left ? deltaX : -deltaX
  if (!(inward >= 4)) return left ? '向右拖动裁剪片头' : '向左拖动裁剪片尾'
  if (!(time >= clip.start && time <= clip.end)) return '请在当前片段内裁剪'
  const a = left ? clip.start : time
  const b = left ? time : clip.end
  if (b - a < frame - 1e-8) return '至少裁剪一帧'
  if (clip.end - clip.start - (b - a) < frame - 1e-8) return '至少保留一帧'
  // An edge in an overlap belongs to two shots. Let the user explicitly
  // disable the transition rather than silently trimming its neighbour.
  if (t.transitions?.some((tr) => a < tr.end - 1e-8 && b > tr.start + 1e-8)) return '请先停用交叠转场'
  return [a, b]
}
