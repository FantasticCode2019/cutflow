import { editFps } from './editClock'
import type { Operation, Timeline } from './types'

export const transitionStyles: Record<string, string> = {
  fade: '交叉淡化',
  dissolve: '溶解',
  wipeleft: '向左擦除',
  wiperight: '向右擦除',
  wipeup: '向上擦除',
  wipedown: '向下擦除',
  slideleft: '向左滑动',
  slideright: '向右滑动',
  circleopen: '圆形展开',
  circleclose: '圆形收拢',
  fadeblack: '渐变至黑',
  fadewhite: '渐变至白',
  smoothleft: '平滑左移',
  smoothright: '平滑右移',
  radial: '径向扫过',
}

export const transitionFps = 30

export interface Transition {
  id: string
  style: string
  /** First clip of the incoming shot, including any sub-frame pieces. */
  index: number
  /** Both shots play during this interval on the output clock. */
  start: number
  end: number
  duration: number
}

// Clip boundaries introduced by speed, framing or volume do not separate
// shots. The transition can span those edits without restarting the effect.
export function applyTransitions(
  t: Timeline,
  operations: Operation[],
  splits: ReadonlyMap<number, string[]>,
) {
  const transitionFps = editFps(t.fps)
  const { clips } = t
  if (!operations.length || clips.length < 2) return
  const shots = [0]
  for (let i = 1; i < clips.length; i++) {
    const left = clips[i - 1],
      right = clips[i]
    if (
      left.assetId !== right.assetId ||
      Math.abs(left.out - right.in) > 1e-8 ||
      right.sourceStart - left.sourceEnd > 1e-8 ||
      splits.has(right.sourceStart)
    )
      shots.push(i)
  }
  const transitions: Transition[] = []
  let removed = 0
  for (let j = 1; j < shots.length; j++) {
    const index = shots[j]
    const { sourceStart, start } = clips[index]
    // A cut belongs to the first retained frame on its incoming side. Later
    // operations can replace the style for just a subset of the joins.
    const op = operations.findLast((o) => o.start <= sourceStart + 1e-8 && sourceStart < o.end - 1e-8)
    if (!op) continue
    const before = start - clips[shots[j - 1]].start
    const after = (clips[shots[j + 1]]?.start ?? t.duration) - start
    // Leave half of either shot for a possible neighbouring transition.
    // A one-frame xfade would never show a blend, so keep that join hard.
    const frames = Math.min(
      Math.round(Number(op.params!.duration) * transitionFps),
      Math.floor((Math.min(before, after) * transitionFps) / 2 + 1e-8),
    )
    if (frames < 2) continue
    const end = start - removed / transitionFps
    removed += frames
    transitions.push({
      id: op.id,
      style: String(op.params!.style),
      index,
      start: start - removed / transitionFps,
      end,
      duration: frames / transitionFps,
    })
  }
  if (!transitions.length) return
  t.transitions = transitions
  // Shift entire shots together. Keep local source times and playback rates
  // intact, including edits inside the part that overlaps another shot.
  let next = 0,
    frames = 0
  for (let i = transitions[0].index; i < clips.length; i++) {
    if (transitions[next]?.index === i) frames += Math.round(transitions[next++].duration * transitionFps)
    clips[i].start -= frames / transitionFps
    clips[i].end -= frames / transitionFps
  }
  t.duration = clips[clips.length - 1].end
}
