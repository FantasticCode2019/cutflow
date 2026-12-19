import type { Asset, Project, Clip } from '../types'
import { appendMedia, sourceSpans } from '../sequence'
import { checkProject } from '../document'

export type Placement = 'library' | 'append' | 'replace'

export function canReplace(p: Project, clip: Clip | undefined, ids: string[], tool: string) {
  if (!clip || ids.length !== 1 || clip.assetId !== ids[0]) return false
  if (['sequence', 'grid', 'look', 'background', 'proxy', 'cut'].includes(tool)) return false
  if (['reverse', 'freeze', 'pad', 'loop'].includes(tool))
    return p.sequence.length === 1 && !p.ranges && !p.operations.length && !p.transcript?.length
  return true
}

// Changing a source instance never changes overlay, version or caption IDs.
// Keep every original in the library and preserve file-local trim positions.
export function placeResult(p: Project, asset: Asset, placement: Placement, clip?: Clip): Partial<Project> {
  const change: Partial<Project> = { assets: [...p.assets, asset] }
  if (placement === 'append') Object.assign(change, appendMedia(p, [asset]))
  if (placement === 'replace') {
    const spans = sourceSpans(p)
    const i = spans.findIndex(
      (s) =>
        s.asset.id === clip?.assetId && s.start <= clip.sourceStart + 1e-8 && s.end > clip.sourceStart + 1e-8,
    )
    if (i < 0) throw Error('找不到原片所在的位置')
    change.sequence = p.sequence.with(i, asset.id)
    if (p.ranges || p.operations.length || p.transcript?.length || p.sequence.length > 1) {
      if (asset.duration < spans[i].out - 1e-8) throw Error('新素材过短，已保留原时间线')
      change.ranges = spans.map((s) => ({ in: s.in, out: s.out }))
    }
  }
  checkProject({ ...p, ...change })
  return change
}
