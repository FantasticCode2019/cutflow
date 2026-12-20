import { app, dialog } from 'electron'
import { stickerExtensions } from '../../core/stickerCatalog'
import { extensions } from '../assetRegistry'
import { BrandLibrary } from '../brandLibrary'
import type { DesktopContext } from './context'

export function registerBrandLibrary({ router, win, registry, jobs }: DesktopContext) {
  const library = new BrandLibrary(app.getPath('userData'), registry, async (action, stickers) => {
    const add = action === 'add'
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: add ? '添加品牌素材' : '重新连接品牌素材',
      properties: add ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: stickers
        ? [{ name: '贴纸 · GIF、PNG、WebP、JPEG', extensions: stickerExtensions }]
        : [{ name: '视频、图片和音频', extensions }],
    })
    return canceled ? [] : filePaths
  })
  router.handle('brandLibrary', (command) => jobs.run('brand', (signal) => library.command(command, signal)))
  router.handle('loadBrand', (id, count, candidates) =>
    jobs.run('import', (signal) => library.load(id, count, signal, candidates)),
  )
}
