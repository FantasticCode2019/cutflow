import type { Asset, Project, SourceRange } from './types'

export type SourceSpan = SourceRange & { start: number; end: number; asset: Asset }

// An occurrence has a range in the original file and a position in the
// uncut sequence. The same file may supply arbitrarily many occurrences.
export function sourceSpans(
  project: Project,
  assets = new Map(project.assets.map((a) => [a.id, a])),
): SourceSpan[] {
  const { sequence, ranges } = project
  if (ranges !== undefined && (!Array.isArray(ranges) || ranges.length !== sequence.length))
    throw Error('素材片段数量与时间线不匹配')
  let duration = 0
  return sequence.map((id, i) => {
    const asset = assets.get(id)
    if (!asset || asset.kind !== 'video' || !Number.isFinite(asset.duration) || asset.duration <= 0)
      throw Error('时间线中的视频不存在或时长无效，请重新导入素材')
    const r = ranges === undefined ? { in: 0, out: asset.duration } : ranges[i]
    if (
      !r ||
      !Number.isFinite(r.in) ||
      !Number.isFinite(r.out) ||
      r.in < 0 ||
      r.out - r.in <= 1e-8 ||
      r.out > asset.duration + 1e-8
    )
      throw Error('素材片段入点或出点无效')
    const start = duration
    duration += r.out - r.in
    return { asset, start, end: duration, in: r.in, out: r.out }
  })
}

// Legacy projects stay compact until an edit needs a partial occurrence.
export function appendMedia(project: Project, videos: Asset[]) {
  const sequence = project.sequence.concat(videos.map((a) => a.id))
  const ranges = project.ranges?.concat(videos.map((a) => ({ in: 0, out: a.duration })))
  return { sequence, ranges }
}
