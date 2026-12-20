import { isStickerAsset } from './stickers'
import type { Asset, Project } from './types'

export const roleNames = { main: '主画面', broll: '补充镜头', sticker: '贴纸' }
export type MediaRole = keyof typeof roleNames

export function checkRole(a: Asset | undefined, value: unknown): asserts value is MediaRole {
  if (a?.kind !== 'video' || typeof value !== 'string' || !Object.hasOwn(roleNames, value))
    throw Error('素材用途无效，请为画面素材选择 main、broll 或 sticker')
  if (value === 'sticker' && !isStickerAsset(a)) throw Error('贴纸仅支持静态图片和 GIF')
}

// Keep intent separate from decoding. A PNG can be a slide, B-roll or decoration.
// Existing documents have no explicit roles. Respect their sequence and actual uses.
export function mediaRoles(p: Project) {
  const roles = new Map<string, MediaRole>()
  for (const op of p.operations) if (op.assetId && op.layer?.sticker) roles.set(op.assetId, 'sticker')
  for (const op of p.operations)
    if (op.assetId && op.kind === 'overlay' && !op.layer?.sticker) roles.set(op.assetId, 'broll')
  for (const id of p.sequence) roles.set(id, 'main')
  if (p.mediaRoles !== undefined) {
    if (!p.mediaRoles || typeof p.mediaRoles !== 'object' || Array.isArray(p.mediaRoles))
      throw Error('无效的素材用途')
    const byId = new Map(p.assets.map((a) => [a.id, a]))
    for (const [id, role] of Object.entries(p.mediaRoles)) {
      checkRole(byId.get(id), role)
      roles.set(id, role)
    }
  }
  return roles
}

// Use the same pool for local matching and the model's numbered choices.
// A sticker stays available to manual controls, but never becomes a default shot.
export function bRollAssets(project: Project) {
  const roles = mediaRoles(project)
  const main = new Set(project.sequence)
  return project.assets.filter(
    (a) =>
      a.kind === 'video' &&
      !a.offline &&
      a.duration > 0 &&
      !main.has(a.id) &&
      !['main', 'sticker'].includes(roles.get(a.id) ?? 'broll'),
  )
}

export function defaultVideo(project: Project, except?: string) {
  const available = (a: Asset) => a.kind === 'video' && !a.offline && a.id !== except
  const extra = bRollAssets(project).find(available)
  if (extra) return extra
  const roles = mediaRoles(project)
  return project.assets.find((a) => available(a) && roles.get(a.id) !== 'sticker')
}

export function retainRoles(p: Pick<Project, 'mediaRoles'>, keep: Set<string>) {
  if (!p.mediaRoles) return
  const rows = Object.entries(p.mediaRoles).filter(([id]) => keep.has(id))
  if (rows.length) return Object.fromEntries(rows)
}

// Use library order for stable output numbering and resume checkpoints.
export function batchAssets(p: Project, ids?: string[]) {
  const visual = p.assets.filter((a) => a.kind === 'video')
  if (ids === undefined) {
    const roles = mediaRoles(p)
    return visual.filter((a) => roles.get(a.id) !== 'sticker')
  }
  if (!Array.isArray(ids) || !ids.length) throw Error('请至少勾选一项要批量处理的素材')
  const selected = new Set(ids)
  const items = visual.filter((a) => selected.has(a.id))
  if (items.length !== ids.length) throw Error('批量处理的素材重复、缺失或不是画面')
  return items
}
