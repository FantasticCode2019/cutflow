import { retainRoles } from './mediaRoles'
import { editSnapshot, usedAssets } from './document'
import type { Project } from './types'

export const variantScope = (id: string) => 'variant:' + id

// Project references, not visible output, determine which whole files to
// copy. Pending and disabled edits may be re-enabled by the recipient.
export function selectPackage(p: Project, scope: string): Project {
  if (scope === 'all') return p
  const selected = p.versions?.find((v) => variantScope(v.id) === scope)
  if (!selected && scope !== 'current' && scope !== 'referenced') throw Error('请选择有效的打包范围')
  const edit: Project = {
    ...p,
    ...(selected ? { ...editSnapshot(selected), name: selected.name } : {}),
    versions: selected ? [selected] : scope === 'referenced' ? p.versions : undefined,
    assistant: undefined,
  }
  const refs = usedAssets(edit)
  return {
    ...edit,
    ...(edit.mediaRoles && { mediaRoles: retainRoles(edit, refs) }),
    assets: p.assets.filter((a) => refs.has(a.id)),
  }
}
