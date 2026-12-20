import { dialog } from 'electron'
import { basename } from 'node:path'
import { extensions } from '../assetRegistry'
import { matchOffline, validateOfflineReplacement } from '../offlineMedia'
import { verifyLoaded } from '../projectMedia'
import type { DesktopContext } from './context'

export function registerReconnect({
  router,
  jobs,
  win,
  registry,
}: Pick<DesktopContext, 'router' | 'jobs' | 'win' | 'registry'>) {
  const candidates = new Map<string, string>()
  router.handle('scanOffline', (ids) =>
    jobs.run('reconnect', async (signal) => {
      const assets = [...new Set(ids)].map((id) => registry.offlineAsset(id))
      const { filePaths } = await dialog.showOpenDialog(win, {
        title: '扫描素材文件夹',
        properties: ['openDirectory'],
      })
      if (!filePaths.length) return null
      const results = await matchOffline(assets, filePaths[0], signal)
      signal.throwIfAborted()
      candidates.clear()
      return results.map(({ id, path }) => {
        candidates.set(id, path)
        return { id, name: basename(path) }
      })
    }),
  )
  router.handle('connectOffline', (id, matched) =>
    jobs.run('reconnect', async (signal) => {
      const ref = registry.offlineAsset(id)
      const path = matched
        ? candidates.get(id)
        : (
            await dialog.showOpenDialog(win, {
              title: '选择原始素材',
              properties: ['openFile'],
              filters: [{ name: '原始素材', extensions }],
            })
          ).filePaths[0]
      if (!path) {
        if (matched) throw Error('候选文件已过期，请重新扫描')
        return null
      }
      // Scan results are suggestions only. The file may have changed since the dialog opened.
      await validateOfflineReplacement(ref, path, signal)
      const [asset] = await registry.ingest([path], signal)
      try {
        signal.throwIfAborted()
        verifyLoaded([ref], [asset])
        if (
          registry.offlineAsset(id) !== ref ||
          asset.kind !== ref.kind ||
          !!asset.gif !== !!ref.gif ||
          !!asset.still !== !!ref.still
        )
          throw Error('素材类型与离线记录不匹配')
        if (ref.recording && asset.kind === 'audio') asset.recording = true
        candidates.delete(id)
        return asset
      } catch (error) {
        registry.discard([asset])
        throw error
      }
    }),
  )
}
