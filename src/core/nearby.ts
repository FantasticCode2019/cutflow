import { editFps } from './editClock'
import { proofPlan } from './proof'
import type { Project, Timeline } from './types'

export type NearRange = [number, number]
export type ReadyBand = { range: NearRange; key: string }
// Adjacent seeks should request the same encoded frames, even at the end of a movie.
export function nearbyRange(t: Timeline, time: number): NearRange | undefined {
  const fps = editFps(t.fps)
  const total = Math.round(t.duration * fps)
  if (!total || !Number.isFinite(time)) return
  const width = Math.floor(fps * 4)
  const at = Math.min(total - 1, Math.max(0, Math.floor(time * fps + 1e-7)))
  const start = Math.floor(at / width) * width
  return [start / fps, start + width >= total ? t.duration : (start + width) / fps]
}

// For display only. The renderer revalidates file revisions and the real
// on-disk cache before every foreground preview.
export function nearbyPlan(project: Project, t: Timeline, time: number) {
  const range = nearbyRange(t, time)
  if (!range || project.assets.some((a) => a.offline)) return
  const plan = proofPlan(t, range)
  const [from, until] = plan.imageRange
  if (plan.continuous || until - from > 8 + 1e-6) return
  const key = JSON.stringify([project.ratio, range, plan.parts])
  return { range, key, imageRange: plan.imageRange }
}

export function refreshBands(bands: ReadyBand[], project: Project, t: Timeline) {
  return bands.filter(({ range, key }) => nearbyPlan(project, t, range[0])?.key === key)
}
