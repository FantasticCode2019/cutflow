import { sourceSpans, type SourceSpan } from '../core/sequence'
import type { Asset, Project } from '../core/types'

const EPS = 1e-8

/** Analyze each source recording once. Keep the full sequence clock, including silent inserts. */
export function audioSpans(project: Project) {
  const runs: SourceSpan[] = []
  const assets = new Set<Asset>()
  for (const span of sourceSpans(project)) {
    if (span.asset.hasAudio) assets.add(span.asset)
    const prev = runs.at(-1)
    // A split with no change of source time must not duplicate a sentence or pause across the seam.
    if (prev?.asset === span.asset && Math.abs(prev.out - span.in) <= EPS) {
      prev.out = span.out
      prev.end = span.end
    } else runs.push(span)
  }
  return { assets, runs }
}

/** Intersect sorted file-local results with each occurrence in the unedited sequence. */
export function* projectAudio<T extends { start: number; end: number }>(
  runs: SourceSpan[],
  byAsset: Map<Asset, T[]>,
) {
  for (const run of runs) {
    for (const segment of byAsset.get(run.asset) ?? []) {
      if (segment.start >= run.out) break
      if (segment.end <= run.in) continue
      const start = run.start + Math.max(0, segment.start - run.in)
      const end = Math.min(run.end, run.start + (segment.end - run.in))
      if (end - start > EPS) {
        const next = { ...segment, start, end }
        if ('words' in next && (segment.start < run.in - EPS || segment.end > run.out + EPS))
          delete next.words
        yield next
      }
    }
  }
}
