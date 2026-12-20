import type { RecipeConflict } from './interchange'
import type { Operation, Project, Timeline } from './types'

export type RecipeReview = { missing: string[]; conflicts: RecipeConflict[] }

export type RecipeItem = { title?: string; operation?: Operation; reason: string }
export type RecipeGroups = Record<'editable' | 'flatten' | 'omitted' | 'missing', RecipeItem[]>

// Map the writer's decisions back to the original commands. A command may
// span several clips, or disappear entirely under a cut or a later command.
export function recipeAudit(p: Project, t: Timeline, review: RecipeReview, flat: boolean): RecipeGroups {
  const groups: RecipeGroups = { editable: [], flatten: [], omitted: [], missing: [] }
  const conflicts = new Map<string, string>()
  const incompatible = new Map<string, string>()
  for (const issue of review.conflicts) {
    if (issue.asset) incompatible.set(issue.asset, issue.reason)
    for (const id of issue.operations) conflicts.set(id, issue.reason)
    if (!flat && !issue.asset && !issue.operations.length)
      groups.flatten.push({ title: '整个工程', reason: issue.reason })
  }

  const active = new Set(t.clips.flatMap((clip) => clip.opIds))
  const clips = new Set(t.clips.map((clip) => clip.assetId))
  const music = new Set(t.music.map((track) => track.assetId))
  const extras = new Set<string>()
  for (const lane of [t.captions, t.music, t.overlays, t.transitions, t.effects, t.fades]) {
    for (const o of lane ?? []) active.add(o.id)
  }
  const loudness = t.effects?.findLast((o) => o.effect === 'loudness')
  for (const op of p.operations) {
    let skip = ''
    if (op.status !== 'applied') skip = op.status === 'pending' ? '尚未执行' : '已停用'
    else if (op.kind === 'reframe' && p.ratio !== '9:16') skip = '仅用于 9:16 成片'
    else if (op.kind !== 'cut' && !active.has(op.id)) skip = '没有作用于保留片段'
    else if (op.effect === 'loudness' && op.id !== loudness?.id) skip = '已由后续响度设置替代'
    if (skip) {
      groups.omitted.push({ operation: op, reason: skip })
      continue
    }
    const reason = conflicts.get(op.id)
    if (op.assetId && (reason || !music.has(op.assetId))) extras.add(op.assetId)
    if (flat || reason)
      groups.flatten.push({ operation: op, reason: flat ? '写入成片，无法单独修改' : reason! })
    else {
      const clip = ['cut', 'split', 'speed'].includes(op.kind)
      groups.editable.push({
        operation: op,
        reason: clip ? '保留裁切后的片段和速度，不保留指令历史' : '保留有效参数',
      })
    }
  }

  const missing = new Set(review.missing)
  for (const asset of p.assets) {
    const title = '素材 · ' + asset.name
    const reason = incompatible.get(asset.id)
    if (missing.has(asset.id)) groups.missing.push({ title, reason: '文件已移动、无法读取或内容改变' })
    else if (!clips.has(asset.id) && !music.has(asset.id) && !extras.has(asset.id))
      groups.omitted.push({ title, reason: '未用于本次成片' })
    else if (flat || reason || (extras.has(asset.id) && !clips.has(asset.id)))
      groups.flatten.push({ title, reason: flat ? '原片不随工程复制' : (reason ?? '作为效果素材合成') })
    else groups.editable.push({ title, reason: '引用原片路径，移动后需重新关联' })
  }
  if (p.transcript?.length) groups.omitted.push({ title: '逐字稿与说话人', reason: '只保留成片中的字幕' })
  if (p.versions?.length) groups.omitted.push({ title: '命名方案', reason: '仅转换当前方案' })
  return groups
}
