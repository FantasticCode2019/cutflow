import type { BrowserWindow } from 'electron'
import { extname, resolve } from 'node:path'
import type { IpcRouter } from './router'
import type { DesktopJobs } from '../jobs'
import type { AssetRegistry } from '../assetRegistry'
import type { ExportQueue } from '../exportQueue'
import type { ProjectStore } from '../projectStore'

export interface DesktopContext {
  router: IpcRouter
  jobs: DesktopJobs
  win: BrowserWindow
  registry: AssetRegistry
  queue: ExportQueue
  review: import('../qualityDesk').QualityDesk
  store: ProjectStore
  analysisDir: string
  proofDir: string
}

export const safeName = (name: string) =>
  name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100) || 'Cutflow'
export function checkDestination(registry: AssetRegistry, file: string, ext: string) {
  if (
    extname(file).toLowerCase() !== ext ||
    [...registry.assets.values()].some((a) => resolve(a.path).toLowerCase() === resolve(file).toLowerCase())
  )
    throw Error('请使用新的 ' + ext + ' 文件名，避免覆盖素材')
}
