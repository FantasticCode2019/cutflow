import { app, dialog } from 'electron'
import { join } from 'node:path'
import { checkAssetCount } from '../../core/document'
import { stickerExtensions } from '../../core/stickerCatalog'
import { builtinStickerPath, readGif } from '../stickerFiles'
import { extensions } from '../assetRegistry'
import { mediaFingerprint } from '../projectMedia'
import { gradeFrame } from '../media/gradeFrame'
import { alignCamera } from '../sync'
import { extractAudio } from '../detach'
import { sceneIndex, storyboard, musicBeats } from '../creativeMedia'
import { readMediaIndex, indexSpeech } from '../mediaIndex'
import { analyzeScenes } from '../scenes'
import { registerBrandLibrary } from './brandLibrary'
import { registerSkills } from './skills'
import type { DesktopContext } from './context'

export function registerMedia(ctx: DesktopContext) {
  registerSkills(ctx)
  registerBrandLibrary(ctx)
  const { router, jobs, win, registry } = ctx
  const { handle } = router
  const { run: job } = jobs
  const { assets, paths } = registry
  router.on('discardImports', (ids) => registry.discard(ids.map((id) => ({ id }))))
  router.on('retain', (ids) => registry.retain(ids))
  handle('smoothPreview', (id, cancel) => registry.smoothPreview(id, cancel))
  handle('gifBytes', (id) => readGif(assets.get(id)))
  handle('builtinSticker', (key, currentCount) =>
    job('import', async (signal) => {
      checkAssetCount(currentCount + 1)
      const base = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
      const path = await builtinStickerPath(key, join(base, 'stickers'), app.getPath('userData'))
      const [asset] = await registry.ingest([path], signal)
      return asset
    }),
  )
  handle('pick', (currentCount, stickers) =>
    job('import', async (signal) => {
      const { filePaths } = await dialog.showOpenDialog(win, {
        properties: ['openFile', 'multiSelections'],
        ...(stickers ? { title: '导入贴纸' } : {}),
        filters: stickers
          ? [{ name: '贴纸 · GIF、PNG、WebP、JPEG', extensions: stickerExtensions }]
          : [{ name: '视频、图片和音频', extensions }],
      })
      checkAssetCount(currentCount + filePaths.length)
      return registry.ingest(filePaths, signal)
    }),
  )
  handle('drop', (files: string[], currentCount: number) => {
    checkAssetCount(currentCount + files.length)
    return job('import', (s) => registry.ingest(files, s))
  })
  handle('extractAudio', (id: string, currentCount: number) =>
    job('import', async (signal) => {
      checkAssetCount(currentCount + 1)
      const video = assets.get(id)
      if (!video || video.kind !== 'video' || !video.hasAudio) throw Error('请选择含原声的视频片段')
      const { filePaths } = await dialog.showOpenDialog(win, {
        title: '保存整条原始音频为 FLAC（包含已剪掉的部分）',
        buttonLabel: '保存原始音频',
        properties: ['openDirectory', 'createDirectory'],
      })
      if (!filePaths[0]) return null
      signal.throwIfAborted()
      if ((await mediaFingerprint(video.path)) !== video.fingerprint)
        throw Error('原片内容已变更，请重新关联素材')
      const file = await extractAudio(video, filePaths[0], signal)
      const [audio] = await registry.ingest([file], signal)
      audio.recording = true
      return audio
    }),
  )
  handle('demo', () =>
    job('import', (s) =>
      registry.ingest(
        ['veo_sea', 'veo_rain', 'real_city', 'real_fireworks'].map((n) =>
          join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'samples', n + '.mp4'),
        ),
        s,
      ),
    ),
  )
  handle('speechSample', () =>
    job('import', (signal) =>
      registry.ingest(
        [join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'samples', 'ai_talk_en.mp4')],
        signal,
      ),
    ),
  )
  function registered(id: string) {
    const asset = assets.get(id)
    if (!asset) throw Error('请重新导入素材')
    return asset
  }
  handle('gradeFrame', (p, frame, channel) =>
    job(channel, (signal) => {
      const timeline = registry.hydrate(p, true)
      return gradeFrame(p, timeline, frame, signal)
    }),
  )
  handle('mediaIndex', (ids) =>
    job('media-index', (signal) =>
      Promise.all(ids.map((id) => readMediaIndex(ctx.analysisDir, registered(id), signal))),
    ),
  )
  handle('indexSpeech', (id, part) =>
    job('media-index', (signal, send) =>
      indexSpeech(
        ctx.analysisDir,
        registered(id),
        part,
        signal,
        (message) => send('media-index-progress', message),
        async (detail) => {
          signal.throwIfAborted()
          const choice = await dialog.showMessageBox(win, {
            type: 'question',
            message: '将选定区间的原片音频发送到语音识别服务？',
            detail,
            buttons: ['取消', '发送音频并建立索引'],
            cancelId: 0,
            defaultId: 0,
          })
          signal.throwIfAborted()
          return choice.response === 1
        },
      ),
    ),
  )
  handle('storyboard', (id, part) => job('scenes', (signal) => storyboard(registered(id), part, signal)))
  handle('sceneIndex', (id, part, update) =>
    job('scenes', (signal) => sceneIndex(ctx.analysisDir, registered(id), part, signal, update)),
  )
  handle('musicBeats', (id, offset, length) =>
    job('scenes', (signal) => musicBeats(registered(id), offset, length, signal)),
  )
  handle('analyzeScenes', (id: string, part: number = 0) =>
    job('scenes', (signal) => {
      const asset = assets.get(id),
        path = paths.get(id)
      if (!asset || !path) throw Error('请重新导入视频')
      return analyzeScenes(asset, path, signal, part)
    }),
  )
  handle('align', (primary: string, other: string) =>
    job('sync', async (signal) => {
      const a = assets.get(primary),
        b = assets.get(other)
      if (!a || !b || a.id === b.id || a.kind !== 'video' || b.kind !== 'video')
        throw Error('请选择不同的机位视频')
      return alignCamera(a, b, signal)
    }),
  )
}
