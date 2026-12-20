import type { Bridge } from '../core/bridge'
import type { Project } from '../core/types'

// Assets are registered for GIF preview before the editor owns them. A
// cancelled review, stale request or unchecked step must release its imports.
export function stickerImports(api: Pick<Bridge, 'builtinSticker' | 'discardImports'>) {
  const pending = new Set<string>()
  let disposed = false
  return {
    async load(key: string, count: number) {
      if (disposed) throw Error('已取消加载贴纸')
      const item = await api.builtinSticker(key, count)
      if (disposed) {
        api.discardImports([item.id])
        throw Error('已取消加载贴纸')
      }
      pending.add(item.id)
      return item
    },
    release(saved?: Project) {
      disposed = true
      if (saved) for (const asset of saved.assets) pending.delete(asset.id)
      if (pending.size) api.discardImports([...pending])
      pending.clear()
    },
  }
}
