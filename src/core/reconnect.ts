import { checkProject } from './document'
import { remapAssetIds, type Entry } from './history'
import type { EditorHistory } from './editorHistory'
import type { Asset, Project } from './types'

// A reconnect changes the media backing an edit, including every undo and
// redo snapshot. It must never create an edit that restores a dead session ID.
export function reconnectHistory(state: EditorHistory, id: string, replacement: Asset): EditorHistory {
  const current = state.history.at(-1)!.project
  const ref = current.assets.find((a) => a.id === id)
  if (
    !ref?.offline ||
    replacement.offline ||
    !ref.fingerprint ||
    replacement.fingerprint !== ref.fingerprint ||
    replacement.kind !== ref.kind ||
    !Number.isFinite(replacement.duration) ||
    Math.abs(replacement.duration - ref.duration) > 0.001 ||
    current.assets.some((a) => a.id === replacement.id)
  )
    throw Error('离线素材已变更，请重新连接')
  function connect(row: Entry): Entry {
    const { assets, ...edit } = row.project
    if (!assets.some((a) => a.id === id)) return row
    const ids = new Map(assets.map((a) => [a.id, a.id === id ? replacement.id : a.id]))
    const project: Project = {
      ...structuredClone(edit),
      assets: assets.map((a) => (a.id === id ? replacement : a)),
    }
    remapAssetIds(project, ids)
    return { ...row, project }
  }
  const history = state.history.map(connect)
  return {
    ...state,
    history,
    future: state.future.map(connect),
    edited: checkProject(history.at(-1)!.project),
  }
}
