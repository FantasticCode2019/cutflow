import { dialog } from 'electron'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { rename, unlink, writeFile } from 'node:fs/promises'
import type { Project } from '../../core/types'
import type { SavedStep } from '../../core/history'
import { prepareRecipe } from '../../core/interchange'
import { checkRecipeSources, checkSources, type Relink } from '../projectMedia'
import { extensions } from '../assetRegistry'
import { openProject } from '../openProject'
import { projectText, atomicWrite, maxFileBytes } from '../projectStore'
import { safeName, checkDestination } from './context'
import type { DesktopContext } from './context'

export function registerProjects({ router, jobs, win, registry, store }: DesktopContext) {
  const { handle } = router
  const { run: job } = jobs
  const chooseOriginal =
    (signal: AbortSignal): Relink =>
    async (path, changed, required) => {
      signal.throwIfAborted()
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: changed ? '素材内容已变更，请重新关联原片' : '找不到原始素材',
        detail:
          path +
          '\n选择原片后，同目录下内容匹配的其他素材会自动关联。' +
          (required ? '' : '\n当前工程和所有方案均未使用此素材，可以跳过。'),
        buttons: required ? ['选择原片', '取消打开'] : ['选择原片', '取消打开', '跳过此素材'],
        cancelId: 1,
      })
      signal.throwIfAborted()
      if (response === 2) return 'skip'
      if (response !== 0) return null
      const { filePaths } = await dialog.showOpenDialog(win, {
        title: '重新关联素材',
        properties: ['openFile'],
        filters: [{ name: '视频、图片和音频', extensions }],
      })
      return filePaths[0] ?? null
    }
  const projects = [{ name: 'Cutflow 工程', extensions: ['cutflow'] }]
  handle('recent', () => store.list())
  handle('forget', (key: string) => store.forget(key))
  handle('backup', (key: string, p: Project, steps: SavedStep[]) => {
    registry.hydrate(p)
    return store.backup(key, p, steps)
  })
  handle('open', (key) =>
    job('import', async (signal) => {
      const entry = key ? await store.resolve(key) : null
      signal.throwIfAborted()
      const file =
        entry?.file ??
        (
          await dialog.showOpenDialog(win, {
            properties: ['openFile'],
            filters: [{ name: 'Cutflow 或 ffmpeg-skill 工程', extensions: ['cutflow', 'json'] }],
          })
        ).filePaths[0]
      if (!file) return null
      const doc = await openProject(file, registry, chooseOriginal(signal), signal)
      signal.throwIfAborted()
      if (doc && !entry?.draft) await store.remember(file).catch(() => {})
      return doc
    }),
  )
  handle('save', async (p: Project, steps: SavedStep[]) => {
    registry.hydrate(p)
    const { filePath } = await dialog.showSaveDialog(win, {
      defaultPath: safeName(p.name) + '.cutflow',
      filters: projects,
    })
    if (!filePath) return false
    checkDestination(registry, filePath, '.cutflow')
    await atomicWrite(filePath, projectText(p, steps))
    await store.remember(filePath).catch(() => {})
    return true
  })
  async function writeRecipe(file: string, doc: unknown) {
    const tmp = file + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', { flag: 'wx' })
      await rename(tmp, file)
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
  function prepare(p: Project) {
    const timeline = registry.hydrate(p)
    const sub = 'captions-' + randomUUID() + '.srt'
    const { json, srt, conflicts } = prepareRecipe(p, timeline, sub)
    if (json && Buffer.byteLength(JSON.stringify(json, null, 2) + '\n') > maxFileBytes)
      conflicts.push({ reason: '可编辑工程超过 16 MB，请选择合成工程', operations: [] })
    if (srt && Buffer.byteLength(srt) > 8 * 1024 * 1024)
      conflicts.push({ reason: '字幕文件超过 8 MB，请选择合成工程', operations: [] })
    return { json, sub, srt, conflicts }
  }
  handle('inspectRecipe', (p: Project) =>
    job('recipe-check', async (signal) => {
      const { conflicts } = prepare(p)
      const missing = await checkRecipeSources(p, signal)
      return { missing, conflicts }
    }),
  )
  handle('saveRecipe', async (p: Project) => {
    const { json, sub, srt, conflicts } = prepare(p)
    if (!json || conflicts.length) throw Error(conflicts[0].reason)
    const { filePath } = await dialog.showSaveDialog(win, {
      defaultPath: safeName(p.name) + '.json',
      filters: [{ name: 'ffmpeg-skill 工程', extensions: ['json'] }],
    })
    if (!filePath) return null
    checkDestination(registry, filePath, '.json')
    await checkSources(p)
    if (srt) await writeFile(join(dirname(filePath), sub), srt, { flag: 'wx' })
    try {
      await writeRecipe(filePath, json)
    } catch (error) {
      if (srt) await unlink(join(dirname(filePath), sub)).catch(() => {})
      throw error
    }
    return filePath
  })
}
