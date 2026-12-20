import { useEffect, useRef, useState } from 'react'
import type { BrandCommand, BrandItem } from '../core/brandLibrary'
import type { Bridge } from '../core/bridge'
import type { useProjectFiles } from './useProjectFiles'

export function useBrandLibrary(
  api: Pick<Bridge, 'brandLibrary'>,
  page: string,
  importMedia: ReturnType<typeof useProjectFiles>['importMedia'],
  report: (e: unknown) => void,
) {
  const [items, setItems] = useState<BrandItem[]>([])
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  async function update(command: BrandCommand) {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    try {
      const next = await api.brandLibrary(command)
      if (next) setItems(next)
      return !!next
    } catch (error) {
      report(error)
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  // Defer disk checks until the user actually opens a consuming panel.
  useEffect(() => {
    if (page === 'stickers') void update({ action: 'list' })
  }, [page])
  return { items, busy, update, useItem: (brand: BrandItem) => void importMedia({ brand }) }
}
