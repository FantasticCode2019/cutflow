import { dialog } from 'electron'
import { randomUUID } from 'node:crypto'
import { dirname, extname, join } from 'node:path'
import { rename, unlink, writeFile } from 'node:fs/promises'
import type { Project } from '../../core/types'
import type { SavedStep } from '../../core/history'
import { prepareRecipe } from '../../core/interchange'
import { checkRecipeSources, checkSources, type Relink } from '../projectMedia'
import { canOpenOffline } from '../offlineMedia'
import { registerReconnect } from './reconnect'
import { extensions } from '../assetRegistry'
import { openProject } from '../openProject'
import { compareProjectFile, saveProjectFile, maxFileBytes } from '../projectStore'
import { fileVersion, ProjectConflict } from '../projectWrites'
import { safeName, checkDestination } from './context'
import type { DesktopContext } from './context'

export function registerProjects({ router, jobs, win, registry, store }: DesktopContext) {
  registerReconnect({ router, jobs, win, registry })
  const { handle } = router
  const { run: job } = jobs
  function chooseOriginal(signal: AbortSignal): Relink {
    let leaveOffline = false
    return async (path, changed, required, ref) => {
      signal.throwIfAborted()
      const mayDefer = canOpenOffline(ref)
      if (leaveOffline && mayDefer) return 'offline'
      const buttons = ['选择原片', '取消打开']
      if (!required) buttons.push('跳过此素材')
      if (mayDefer) buttons.push('离线打开')
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: changed ? '素材内容已变更，请重新关联原片' : '找不到原始素材',
        detail:
          path +
          '\n选择原片后，同目录下内容匹配的其他素材会自动关联。' +
          (required ? '' : '\n当前工程和所有方案均未使用此素材，可以跳过。') +
          (mayDefer ? '\n离线打开会保留缺失素材的时长和切点，可在素材库中集中重新连接。' : ''),
        buttons,
        cancelId: 1,
      })
      signal.throwIfAborted()
      if (buttons[response] === '离线打开') {
        leaveOffline = true
        return 'offline'
      }
      if (buttons[response] === '跳过此素材') return 'skip'
      if (response !== 0) return null
      const { filePaths } = await dialog.showOpenDialog(win, {
        title: '重新关联素材',
        properties: ['openFile'],
        filters: [{ name: '视频、图片和音频', extensions }],
      })
      return filePaths[0] ?? null
    }
  }
  const projects = [{ name: 'Cutflow 工程', extensions: ['cutflow'] }]
  handle('recent', () => store.list())
  handle('forget', (key: string) => store.forget(key))
  handle('backup', (key: string, p: Project, steps: SavedStep[]) => {
    registry.hydrate(p, true)
    return store.backup(key, p, steps)
  })
  async function readProject(file: string, signal: AbortSignal, draft = false, expected?: string) {
    const track = !draft && extname(file).toLowerCase() === '.cutflow'
    const version = track ? await fileVersion(file) : undefined
    if (expected && version !== expected) throw Error('工程再次发生变化，请重新核对后再加载')
    const doc = await openProject(file, registry, chooseOriginal(signal), signal)
    signal.throwIfAborted()
    if (!doc) return null
    if (track && (!version || version !== (await fileVersion(file))))
      throw Error('读取期间工程发生变化，请重新打开')
    if (!draft) await store.remember(file).catch(() => {})
    return { ...doc, origin: version ? { file, version, revision: doc.project.revision } : undefined }
  }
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
      return readProject(file, signal, entry?.draft)
    }),
  )
  handle('save', async (p: Project, steps: SavedStep[], origin) => {
    registry.hydrate(p, true)
    const name = safeName(p.name)
    // Use the actual name chosen for a copy. Only suggest paths recorded
    // by the main process, never arbitrary locations supplied over IPC.
    const known = origin ? await store.resolve(origin.file).catch(() => null) : null
    const { filePath } = await dialog.showSaveDialog(win, {
      defaultPath: known && !known.draft ? known.file : name + '.cutflow',
      filters: projects,
    })
    if (!filePath) return null
    checkDestination(registry, filePath, '.cutflow')
    async function write(file: string, copy = false) {
      const saved = await saveProjectFile(file, p, steps, copy ? undefined : origin)
      await store.remember(file).catch(() => {})
      return { saved }
    }
    try {
      return await write(filePath)
    } catch (e) {
      if (!(e instanceof ProjectConflict)) throw e
      const diff = await compareProjectFile(filePath, p, origin)
      const reload = e.reason === 'changed' && diff.version
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: '工程保存冲突 · 未覆盖磁盘文件',
        detail: [
          e.message,
          diff.detail,
          reload
            ? '重新加载会先把当前编辑保留在「最近工程与自动保存」中。'
            : '可以另存副本，或取消并稍后再试。',
        ].join('\n\n'),
        buttons: ['取消', '另存副本', ...(reload ? ['备份后重新加载'] : [])],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (response === 1) {
        const { filePath: copy } = await dialog.showSaveDialog(win, {
          title: '另存副本',
          defaultPath: join(dirname(filePath), name + '-副本.cutflow'),
          filters: projects,
        })
        if (!copy) return null
        checkDestination(registry, copy, '.cutflow')
        if (copy === filePath) throw Error('另存副本请使用新的文件名')
        return write(copy, true)
      }
      if (response !== 2 || !reload) return null
      return job('import', async (signal) => {
        // The ordinary draft may be dropped by a project switch. Preserve
        // this snapshot independently, including undo and linked assets.
        await store.backup(randomUUID(), p, steps)
        const doc = await readProject(filePath, signal, false, reload)
        return doc ? { reload: doc } : null
      })
    }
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
