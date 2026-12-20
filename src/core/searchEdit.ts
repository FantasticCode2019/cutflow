import type { Project, Timeline } from './types'
import { editFps } from './editClock'
import { checkProject } from './document'
import { insertSequence } from './rearrange'
import type { MediaHit } from './mediaSearch'
import { checkTrackLocks } from './trackLocks'

// Search results point into original files. Do not apply the current
// timeline's speed, captions or cut offsets to the same media again.
export function insertSearchResults(
  p: Project,
  t: Timeline,
  hits: Pick<MediaHit, 'assetId' | 'start' | 'end'>[],
  at?: number,
) {
  if (!hits.length) throw Error('请先选择原片片段')
  const byId = new Map(p.assets.map((a) => [a.id, a]))
  for (const hit of hits) {
    const asset = byId.get(hit.assetId)
    if (!asset || asset.kind !== 'video' || asset.still || asset.offline)
      throw Error('请先重新连接选中的视频原片')
    if (
      !Number.isFinite(hit.start) ||
      !Number.isFinite(hit.end) ||
      hit.start < 0 ||
      hit.end > asset.duration + 1e-8 ||
      hit.end - hit.start <= 1e-8
    )
      throw Error('请检查原片的入点和出点')
    if (hit.end - hit.start < 1 / editFps(t.fps) - 1e-8)
      throw Error('每段原片至少要保留一帧，请调整入点和出点')
  }
  const result = insertSequence(p, t, at ?? t.duration, {
    sequence: hits.map((h) => h.assetId),
    ranges: hits.map((h) => ({ in: h.start, out: h.end })),
    operations: [],
  })
  checkTrackLocks(new Set(p.trackLocks), p, t, result.project, checkProject(result.project))
  return result
}
