import type { Project } from './types'
import { batchAssets } from './mediaRoles'
import { blank } from './document'
import { sourceSpans } from './sequence'
type Template = { label: string; ratio?: Project['ratio']; crop?: boolean; lufs?: number; wave?: boolean }
const upright = { ratio: '9:16', crop: true, lufs: -14 } as const
const wide = { ratio: '16:9', lufs: -14 } as const
export const templates: Record<string, Template> = {
  current: { label: '当前工程' },
  youtube: { label: 'YouTube', ...wide },
  'youtube-shorts': { label: 'YouTube Shorts', ...upright },
  shorts: { label: 'Shorts', ...upright },
  reels: { label: 'Instagram Reels', ...upright },
  tiktok: { label: 'TikTok', ...upright },
  facebook: { label: 'Facebook', ...wide },
  linkedin: { label: 'LinkedIn', ratio: '1:1', lufs: -14, crop: true },
  x: { label: 'X', ...wide },
  podcast: { label: '视频播客', lufs: -16 },
  audiogram: { label: '音频波形视频', ratio: '16:9', lufs: -14, wave: true },
}
export function delivery(project: Project, id: string) {
  if (!Object.hasOwn(templates, id)) throw Error('导出模板无效')
  const template = templates[id]
  return { template, project: { ...project, ratio: template.ratio ?? project.ratio } }
}
// For a library batch, only whole-source processing can be unambiguously
// reapplied. Never carry a title, private transcript or another clip across.
export const batchIds = [
  'color',
  'grade',
  'lut',
  'denoise',
  'stabilize',
  'voice',
  'eq',
  'noise',
  'compressor',
  'loudness',
]
export function sharedProcessing(p: Project) {
  const duration = sourceSpans(p).at(-1)?.end ?? 0
  return p.operations.filter(
    (o) =>
      o.status === 'applied' &&
      o.kind === 'effect' &&
      batchIds.includes(o.effect!) &&
      (o.effect === 'loudness' || (o.start === 0 && o.end >= duration - 1e-6)),
  )
}
export function batchProjects(p: Project, ids?: string[]) {
  const shared = sharedProcessing(p)
  return batchAssets(p, ids).map((a) => ({
    ...blank(),
    name: a.name,
    ratio: p.ratio,
    assets: [a],
    sequence: [a.id],
    operations: shared.map((o) => ({ ...o, start: 0, end: a.duration })),
  }))
}
