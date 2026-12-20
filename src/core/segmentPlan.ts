import { effects } from './effects'
import { frameClock } from './encoding'
import { exportWindow } from './exportRange'
import { isLocalVideoEffect, renderGuards, sliceTimeline } from './proof'
import type { Timeline } from './types'

type Part = { timeline: Timeline; window: { fromFrame: number; toFrame: number }; frames: number }
type Plan = { parts: Part[]; reason?: string }
const continuous = (reason: string): Plan => ({ parts: [], reason })

// The audio graph runs once on the full clock. Do not let ducking,
// normalization or a changed music bed invalidate cached video.
export function segmentPlan(t: Timeline, fps: number, selection?: [number, number], seconds = 60): Plan {
  const clock = frameClock(fps)
  const total = clock.frame(t.duration)
  if (!t.clips.length || !Number.isSafeInteger(total) || total < 1) throw Error('没有可导出的视频帧')
  const { fromFrame, toFrame } =
    selection === undefined ? { fromFrame: 0, toFrame: total } : exportWindow(t.duration, fps, selection)
  if (!Number.isFinite(seconds) || seconds * clock.fps < 1) throw Error('分段时长至少需要一帧')
  if (toFrame - fromFrame <= clock.frame(seconds)) return continuous('导出范围不超过一段，使用连续导出')

  // Anchor cuts to absolute time, rounding each boundary independently.
  // A fixed rounded stride would drift at NTSC rates and changing only the
  // selection would invalidate otherwise identical interior segments.
  const firstCut = Math.floor(fromFrame / (seconds * clock.fps)) + 1
  const afterCut = Math.ceil(toFrame / (seconds * clock.fps))
  if (afterCut - firstCut >= 4096) return continuous('分段数量过多，请增大分段时长')
  const video: Timeline = {
    ...t,
    music: [],
    mixer: undefined,
    effects: (t.effects ?? []).filter((o) => effects[o.effect ?? '']?.group !== '音频'),
    clips: t.clips.map((clip) => ({ ...clip, volume: 1, opIds: [] })),
  }
  for (const op of video.effects ?? []) {
    // Even a disabled lut3d pass converts every frame through RGB. Omitting
    // the pass outside the timed span would shift chroma at cache edges.
    if (op.effect !== 'lut' && isLocalVideoEffect(op.effect)) continue
    const name = effects[op.effect ?? '']?.title ?? '未知效果'
    return continuous(name + '需要连续处理，使用整段导出')
  }

  const guards = renderGuards(video, total, clock.fps)
  const inside = (frame: number) => guards.find((g) => g.fromFrame < frame && frame < g.toFrame)
  const cuts = [fromFrame]
  for (let n = firstCut; n < afterCut; n++) {
    const target = clock.frame(n * seconds)
    const guard = inside(target)
    // Include the complete blend, fade or entrance on one side. If it
    // reaches the end of the selection, place the cut just before it.
    const cut = !guard ? target : guard.toFrame < toFrame ? guard.toFrame : guard.fromFrame
    if (cut > cuts.at(-1)! && cut < toFrame) cuts.push(cut)
  }
  if (cuts.length === 1) return continuous('没有安全的分段切点，使用连续导出')
  cuts.push(toFrame)
  const parts: Part[] = []
  for (let i = 1; i < cuts.length; i++) {
    const start = cuts[i - 1]
    const end = cuts[i]
    // A selection can start inside an animation or end inside a dissolve.
    // Supply its required context but trim the result on the output clock.
    const first = i === 1 ? (inside(start)?.fromFrame ?? start) : start
    const after = i === cuts.length - 1 ? (inside(end)?.toFrame ?? end) : end
    const timeline = sliceTimeline(video, first, after, clock.fps, true)
    parts.push({
      timeline,
      window: { fromFrame: start - first, toFrame: end - first },
      frames: end - start,
    })
  }
  return { parts }
}
