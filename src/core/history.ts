import type { Asset, Project } from './types'
import { checkProject, editSnapshot } from './document'

export type Entry = { project: Project; action: string }
export type SavedStep = { action: string; assetIds: string[]; edit: Omit<Project, 'assets'> }

export function priorSteps(history: Entry[]): SavedStep[] {
  return history.slice(-11, -1).map(({ project: { assets, ...edit }, action }) => ({
    action,
    assetIds: assets.map((a) => a.id),
    edit,
  }))
}

// A historical edit shares the media registry, never previews or extra paths.
// Restore only a continuous suffix. A skipped, unreferenced asset can invalidate
// the oldest undo steps without preventing the actual project from loading.
export function restoreSteps(
  steps: SavedStep[] | undefined,
  current: Project,
  ids: Map<string, string>,
): Entry[] {
  const result: Entry[] = []
  if (!Array.isArray(steps)) return result
  const library = new Map(current.assets.map((a) => [a.id, a]))
  let revision = current.revision
  for (const row of steps.slice(-10).reverse()) {
    try {
      const { action, assetIds, edit } = row
      if (typeof action !== 'string' || edit.revision >= revision || assetIds.length > library.size) break
      const assets = assetIds.map((id) => library.get(ids.get(id)!))
      if (assets.some((a) => !a)) break
      const p: Project = {
        version: edit.version,
        revision: edit.revision,
        name: edit.name,
        ...editSnapshot(edit),
        versions: edit.versions,
        ...(edit.mediaRoles && { mediaRoles: edit.mediaRoles }),
        assets: assets as Asset[],
      }
      remapAssetIds(p, ids)
      checkProject(p)
      result.unshift({ action, project: p })
      revision = p.revision
    } catch {
      break
    }
  }
  return result
}

export function remapAssetIds(p: Project, ids: Map<string, string>) {
  function resolve(id: string) {
    const remapped = ids.get(id)
    if (!remapped) throw Error('找不到工程引用的素材')
    return remapped
  }
  if (p.mediaRoles)
    p.mediaRoles = Object.fromEntries(Object.entries(p.mediaRoles).map(([id, value]) => [resolve(id), value]))
  for (const v of [p, ...(p.versions ?? [])]) {
    v.sequence = v.sequence.map(resolve)
    for (const op of v.operations) if (op.assetId) op.assetId = resolve(op.assetId)
  }
}
