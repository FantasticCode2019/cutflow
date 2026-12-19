import { restoreSteps, remapAssetIds, type SavedStep } from '../core/history'
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from 'electron'
import { extname, join, resolve, isAbsolute, basename, dirname } from 'node:path'
import { lstat, readFile, rename, writeFile, stat, unlink } from 'node:fs/promises'
import { mediaFingerprint, locateMedia, verifyLoaded, checkSources, type Relink } from './projectMedia'
import { alignCamera } from './sync'
import { extractAudio } from './detach'
import { trimProxyCache } from './proxyCache'
import { delivery } from '../core/delivery'
import { batchExport, proof } from './delivery'
import type { ProofStats } from '../core/proof'
import { ExportQueue } from './exportQueue'
import type { QueueAction, QueueRequest } from '../core/exportQueue'
import { fromRecipe, recipeSources, recipeCaptionPath, recipeSrt, toRecipe } from '../core/interchange'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { analyzeSilence } from './silence'
import { translateCaptions } from './translation'
import { identifySpeakers } from './speakers'
import { probe, prepare, render, filmstrip } from './media'
import { analyzeScenes } from './scenes'
import { analyzePoster } from './poster'
import { capabilities, plan, previewSpeech, transcribe } from './intelligence'
import { transcribeTimeline, clearTranscriptCache } from './transcription'
import { pruneAnalysisCache } from './transcriptCache'
import { parseSrt, serializeSrt } from '../core/transcript'
import { readSettings, showSettings } from './settings'
import { mediaResponse } from './streams'
import type { Asset, Clip, Project } from '../core/types'
import { verifyInstaller } from './installer'
import type { Installer } from '../core/updates'
import { checkUpdate, releasePage } from './updates'
import { validateEncoding, type Encoding } from '../core/encoding'
import { checkQuality, frameSize, type Quality } from '../core/frameSize'
import { packageProject } from './portable'
import { ProjectStore, maxFileBytes, projectText, atomicWrite } from './projectStore'
import { checkProject, checkAssetCount } from '../core/document'

const dev = !app.isPackaged && process.env.CUTFLOW_DEV === '1'
const page = dev ? 'http://127.0.0.1:5179/' : pathToFileURL(join(__dirname, 'ui/index.html')).href
const paths = new Map<string, string>()
const assets = new Map<string, Asset>()
const cacheTasks = new Map<string, AbortController>()
const jobs = new Map<string, AbortController>()
const background = new AbortController()
const extensions = [
  'mp4',
  'm4v',
  'mov',
  'webm',
  'mkv',
  'avi',
  'mts',
  'm2ts',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'mp3',
  'm4a',
  'aac',
  'wav',
  'ogg',
  'opus',
  'flac',
]

const validMedia = (path: string) =>
  isAbsolute(path) && !/^[\\/]{2}/.test(path) && extensions.includes(extname(path).slice(1).toLowerCase())
const chooseOriginal: Relink = async (path, changed, required) => {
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
let win: BrowserWindow
protocol.registerSchemesAsPrivileged([
  { scheme: 'cutmedia', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
])
const send = (event: string, data: unknown) => {
  if (!win.isDestroyed()) win.webContents.send(event, data)
}
const queue = new ExportQueue((items) => send('queue-changed', items))
async function job<T>(key: string, work: (signal: AbortSignal) => Promise<T>) {
  jobs.get(key)?.abort()
  const controller = new AbortController()
  jobs.set(key, controller)
  try {
    return await work(controller.signal)
  } finally {
    if (jobs.get(key) === controller) jobs.delete(key)
  }
}

// A single background queue keeps batch imports from saturating the video decoder.
let thumbnails = Promise.resolve()
async function ingest(files: string[], signal: AbortSignal) {
  checkAssetCount(files.length)
  const results: Asset[] = []
  if (files.length)
    await trimProxyCache(join(app.getPath('userData'), 'proxies'), new Set([...paths.values(), ...files]))
  for (const file of files) {
    signal.throwIfAborted()
    if (
      typeof file !== 'string' ||
      !validMedia(file) ||
      !(await stat(file).then(
        (s) => s.isFile(),
        () => false,
      ))
    )
      throw Error('找不到本地素材或格式不支持：' + file)
    send('status', `正在读取素材 ${results.length + 1} / ${files.length}`)
    const asset = await probe(file)
    asset.fingerprint = await mediaFingerprint(file)
    signal.throwIfAborted()
    const cache = join(app.getPath('userData'), 'proxies')
    send('status', '准备预览 · ' + asset.name)
    const cancellation = new AbortController()
    cacheTasks.set(asset.id, cancellation)
    const lifetime = AbortSignal.any([signal, background.signal, cancellation.signal])
    await new Promise<void>((ready, reject) => {
      const publish = (preview: { path: string; poster?: string }) => {
        if (signal.aborted) return reject(new Error('已取消导入'))
        paths.set(asset.id, preview.path)
        asset.url = 'cutmedia://local/' + asset.id
        if (asset.still) {
          paths.set('still-' + asset.id, file)
          asset.imageUrl = 'cutmedia://local/still-' + asset.id
        }
        asset.poster = preview.poster
        asset.visual = analyzePoster(preview.poster)
        assets.set(asset.id, asset)
        if (asset.kind === 'video')
          thumbnails = thumbnails
            .then(async () => {
              const strip = await filmstrip(preview.path, asset.duration, cache, lifetime)
              if (strip) send('strip', { id: asset.id, strip })
            })
            .catch(() => {})
        ready()
      }
      prepare(asset, cache, lifetime, publish).then((result) => {
        if (result.peaks) {
          asset.peaks = result.peaks
          send('peaks', { id: asset.id, peaks: asset.peaks })
        }
      }, reject)
    })
    results.push(asset)
  }
  return results
}
function hydrate(p: Project) {
  p.assets = p.assets.map((a) => {
    const asset = assets.get(a.id)
    if (!asset) throw Error('请重新导入素材')
    return asset
  })
  return checkProject(p)
}
const safeName = (name: string) => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100) || 'Cutflow'
function checkDestination(file: string, ext: string) {
  if (
    extname(file).toLowerCase() !== ext ||
    [...assets.values()].some((a) => resolve(a.path).toLowerCase() === resolve(file).toLowerCase())
  )
    throw Error('请使用新的 ' + ext + ' 文件名，避免覆盖素材')
}
ipcMain.on('retain', (e, ids: string[]) => {
  if (e.senderFrame?.url !== page) return
  const keep = new Set(ids)
  for (const [id, task] of cacheTasks)
    if (!keep.has(id)) {
      task.abort()
      cacheTasks.delete(id)
      paths.delete(id)
      paths.delete('still-' + id)
      assets.delete(id)
    }
})
ipcMain.on('cancel', (e, key: string) => {
  if (e.senderFrame?.url === page) jobs.get(key)?.abort()
})
function handle<T extends unknown[]>(key: string, fn: (...args: T) => unknown) {
  ipcMain.handle(key, (e, ...args) => {
    if (e.senderFrame !== win.webContents.mainFrame || e.senderFrame?.url !== page)
      throw Error('无效的请求来源')
    return fn(...(args as T))
  })
}
handle('settings', showSettings)
handle('capabilities', capabilities)
handle('pick', async (currentCount: number) => {
  const { filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '视频、图片和音频', extensions }],
  })
  checkAssetCount(currentCount + filePaths.length)
  return job('import', (s) => ingest(filePaths, s))
})
handle('drop', (files: string[], currentCount: number) => {
  checkAssetCount(currentCount + files.length)
  return job('import', (s) => ingest(files, s))
})
handle('extract-audio', (id: string, currentCount: number) =>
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
    const [audio] = await ingest([file], signal)
    audio.recording = true
    return audio
  }),
)
handle('demo', () =>
  job('import', (s) =>
    ingest(
      ['veo_sea', 'veo_rain', 'real_city', 'real_fireworks'].map((n) =>
        join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'samples', n + '.mp4'),
      ),
      s,
    ),
  ),
)
handle('speech-sample', () =>
  job('import', (signal) =>
    ingest(
      [join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'samples', 'ai_talk_en.mp4')],
      signal,
    ),
  ),
)
const store = new ProjectStore(app.getPath('userData'))
handle('recent', () => store.list())
handle('forget', (key: string) => store.forget(key))
handle('backup', (key: string, p: Project, steps: SavedStep[]) => {
  hydrate(p)
  return store.backup(key, p, steps)
})
handle('open', async (key?: string) => {
  const entry = key ? await store.resolve(key) : null
  const file =
    entry?.file ??
    (
      await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: 'Cutflow 或 ffmpeg-skill 工程', extensions: ['cutflow', 'json'] }],
      })
    ).filePaths[0]
  if (!file) return null
  const doc = await openProject(file)
  if (doc && !entry?.draft) await store.remember(file).catch(() => {})
  return doc
})
async function openProject(file: string) {
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw Error('找不到工程文件，请重新选择工程')
  if (info.size > maxFileBytes) throw Error('工程文件过大')
  let p: Project & { undo?: SavedStep[] }
  try {
    p = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    throw Error('工程文件损坏或无法读取，请检查文件格式')
  }
  if (extname(file).toLowerCase() === '.json') {
    const dir = dirname(file)
    const sources = recipeSources(p)
    checkAssetCount(sources.length)
    const files = sources.map((f) => {
      if (/^[\\/]{2}/.test(f)) throw Error('不支持网络路径')
      return resolve(dir, f)
    })
    const sidecar = recipeCaptionPath(p)
    let srt: string | undefined
    if (sidecar) {
      const path = resolve(dir, sidecar)
      if (dirname(path) !== dir || extname(path).toLowerCase() !== '.srt')
        throw Error('请将引用的 SRT 放在 JSON 同目录')
      const info = await lstat(path)
      if (!info.isFile() || info.size > 8 * 1024 * 1024) throw Error('请使用 8 MB 以内的本地 SRT')
      srt = await readFile(path, 'utf8')
    }
    const unique = [...new Set(files)]
    const loaded = await job('import', (s) => ingest(unique, s))
    const byPath = new Map(unique.map((file, i) => [file, loaded[i]]))
    const doc = fromRecipe(
      p,
      files.map((f) => byPath.get(f)!),
      basename(file, extname(file)),
      srt,
    )
    checkProject(doc)
    return { project: doc, history: [], relinked: false }
  }
  const version = (p as { version?: unknown } | null)?.version
  if (version === 2 || version === 3 || version === 4) p.version = 1
  if (p?.version !== 1 || !Array.isArray(p.assets)) throw Error('无效的 Cutflow 工程')
  checkAssetCount(p.assets.length)
  if (
    p.assets.some((a) => !a || typeof a.id !== 'string' || !a.id.trim()) ||
    new Set(p.assets.map((a) => a.id)).size !== p.assets.length ||
    !Array.isArray(p.sequence) ||
    !Array.isArray(p.operations)
  )
    throw Error('工程素材或指令格式错误')
  for (const a of p.assets) {
    if (typeof a.path === 'string' && /^media\/[0-9]{4}\.[a-z0-9]{1,8}$/.test(a.path) && a.fingerprint)
      a.path = join(dirname(file), a.path)
  }
  let relinked = false
  const loaded = await job('import', async (signal) => {
    const found = await locateMedia(p, validMedia, chooseOriginal, signal)
    if (!found) return null
    const result = await ingest(found.files, signal)
    verifyLoaded(found.kept, result)
    result.forEach((a, i) => {
      if (a.kind === 'audio' && found.kept[i].recording === true) a.recording = true
    })
    relinked = found.kept.length !== p.assets.length || found.kept.some((a, i) => a.path !== found.files[i])
    p.assets = found.kept
    return result
  })
  if (!loaded) return null
  // Verify all saved references and snapshots before replacing their session IDs.
  checkProject({ ...p, assets: loaded.map((asset, i) => ({ ...asset, id: p.assets[i].id })) })
  const ids = new Map(p.assets.map((a, i) => [a.id, loaded[i].id]))
  remapAssetIds(p, ids)
  p.assets = loaded
  const { undo, ...project } = p
  return { project, history: restoreSteps(undo, project, ids), relinked }
}
handle('save', async (p: Project, steps: SavedStep[]) => {
  hydrate(p)
  const { filePath } = await dialog.showSaveDialog(win, {
    defaultPath: safeName(p.name) + '.cutflow',
    filters: projects,
  })
  if (!filePath) return false
  checkDestination(filePath, '.cutflow')
  await atomicWrite(filePath, projectText(p, steps))
  await store.remember(filePath).catch(() => {})
  return true
})
handle('voice-preview', (data: Uint8Array) => job('voice-preview', (s) => previewSpeech(data, s)))
handle('transcribe', (data: Uint8Array) => {
  jobs.get('voice-preview')?.abort()
  return job('assistant', (s) => transcribe(data, s))
})
const analysisDir = () => join(app.getPath('userData'), 'transcripts-v1')
handle('clear-analysis-cache', async () => {
  if (jobs.has('assistant')) throw Error('请先暂停剪辑助手，再清理缓存')
  await clearTranscriptCache(analysisDir())
})
handle('transcript', (p: Project, language: 'auto' | 'zh' | 'en') =>
  job('assistant', async (signal) => {
    hydrate(p)
    if (!['auto', 'zh', 'en'].includes(language)) throw Error('无效的识别语言')
    if (capabilities().asr === 'remote') {
      const choice = await dialog.showMessageBox(win, {
        type: 'question',
        message: '将原片音频发送到已配置的语音识别服务？',
        detail:
          '会发送当前序列引用的完整原始文件音轨，包含入点前、出点后和已剪掉的部分。不会发送画面、配乐或文件名。',
        buttons: ['取消', '发送音频并转录'],
        cancelId: 0,
        defaultId: 0,
      })
      if (choice.response !== 1) throw Error('已取消转录')
    }
    return transcribeTimeline(p, language, signal, (msg) => send('transcript-progress', msg), analysisDir())
  }),
)
handle('translate-captions', (lines: string[], target: string) =>
  job('assistant', (signal) =>
    translateCaptions(
      lines,
      target,
      signal,
      (msg) => send('transcript-progress', msg),
      async (detail) =>
        (
          await dialog.showMessageBox(win, {
            type: 'question',
            message: '发送待翻译的字幕原文？',
            detail,
            buttons: ['取消', '发送并翻译'],
            cancelId: 0,
            defaultId: 0,
          })
        ).response === 1,
    ),
  ),
)
handle('translate-speech', (p: Project) =>
  job('assistant', (signal) => {
    hydrate(p)
    if (capabilities().asr !== 'local') throw Error('原声译英需要本地 Whisper 多语言模型')
    return transcribeTimeline(
      p,
      'translate-en',
      signal,
      (msg) => send('transcript-progress', msg),
      analysisDir(),
    )
  }),
)
handle('analyze-scenes', (id: string, part: number = 0) =>
  job('scenes', (signal) => {
    const asset = assets.get(id),
      path = paths.get(id)
    if (!asset || !path) throw Error('请重新导入视频')
    return analyzeScenes(asset, path, signal, part)
  }),
)
handle('identify-speakers', (p: Project, mode?: 'stereo' | 'mixed') =>
  job('assistant', (signal) => {
    hydrate(p)
    return identifySpeakers(p, signal, mode)
  }),
)
handle('import-srt', async () => {
  const { filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: '字幕文件', extensions: ['srt', 'vtt'] }],
  })
  const path = filePaths[0]
  if (!path) return null
  if (!/\.(srt|vtt)$/i.test(path) || (await stat(path)).size > 8 * 1024 * 1024)
    throw Error('请使用 8 MB 以内的 SRT 或 VTT 字幕')
  return parseSrt(await readFile(path, 'utf8'))
})
handle('export-srt', async (p: Project) => {
  const t = hydrate(p)
  if (!t.captions.length) throw Error('请先生成字幕')
  const { filePath } = await dialog.showSaveDialog(win, {
    defaultPath: safeName(p.name) + '.srt',
    filters: [{ name: '字幕文件', extensions: ['srt'] }],
  })
  if (!filePath) return false
  checkDestination(filePath, '.srt')
  const tmp = filePath + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, serializeSrt(t.captions), { flag: 'wx' })
    await rename(tmp, filePath)
  } finally {
    await unlink(tmp).catch(() => {})
  }
  return true
})
handle(
  'plan',
  (prompt: string, p: Project, time: number, selected?: Clip, includeText = false, previous?: string[]) =>
    job('assistant', (s) => plan(prompt, p, hydrate(p), time, selected, s, includeText === true, previous)),
)
handle('silence', (p: Project) =>
  job('assistant', async (signal) => {
    hydrate(p)
    return analyzeSilence(p, signal, analysisDir(), (msg) => {
      if (!signal.aborted) send('transcript-progress', msg)
    })
  }),
)
async function writeRecipe(file: string, doc: unknown) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', { flag: 'wx' })
    await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}
handle('recipe', async (p: Project) => {
  hydrate(p)
  await checkSources(p)
  const srt = recipeSrt(p)
  const sub = srt ? 'captions-' + randomUUID() + '.srt' : undefined
  const json = toRecipe(p, sub)
  const { filePath } = await dialog.showSaveDialog(win, {
    defaultPath: safeName(p.name) + '.json',
    filters: [{ name: 'ffmpeg-skill 工程', extensions: ['json'] }],
  })
  if (!filePath) return null
  checkDestination(filePath, '.json')
  if (srt && sub) await writeFile(join(dirname(filePath), sub), srt, { flag: 'wx' })
  try {
    await writeRecipe(filePath, json)
  } catch (error) {
    if (sub) await unlink(join(dirname(filePath), sub)).catch(() => {})
    throw error
  }
  return filePath
})
handle('align', (primary: string, other: string) =>
  job('sync', async (signal) => {
    const a = assets.get(primary),
      b = assets.get(other)
    if (!a || !b || a.id === b.id || a.kind !== 'video' || b.kind !== 'video')
      throw Error('请选择不同的机位视频')
    return alignCamera(a, b, signal)
  }),
)
let proofId: string | undefined
handle(
  'proof',
  (
    p: Project,
    frames: Record<string, string>,
    platform: string = 'current',
    quality: Quality = 720,
    selection?: [number, number],
  ) =>
    job('proof', async (signal) => {
      hydrate(p)
      let stats: ProofStats | undefined
      const path = await proof(
        p,
        join(app.getPath('userData'), 'proofs-v1'),
        frames,
        (v) => {
          if (!signal.aborted) send('proof-progress', v)
        },
        signal,
        platform,
        quality,
        selection,
        (value) => {
          stats = value
        },
      )
      signal.throwIfAborted()
      if (!stats) throw Error('预览未完成')
      if (proofId) paths.delete(proofId)
      proofId = randomUUID()
      paths.set(proofId, path)
      return { ...stats, url: 'cutmedia://local/' + proofId }
    }),
)
handle('package', (p: Project) =>
  job('export', async (signal) => {
    hydrate(p)
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: '选择工程打包目录',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (!filePaths.length) return null
    const file = await packageProject(p, filePaths[0], (fraction) => send('progress', fraction), signal)
    await store.remember(file).catch(() => {})
    return file
  }),
)
// Reserve a destination across async source checks and the queue's initial file stat.
const writing = new Set<string>()
async function withDestination<T>(path: string, work: () => Promise<T>) {
  const key = resolve(path).toLowerCase()
  if (writing.has(key) || queue.isReserved(path)) throw Error('此文件已有导出任务，请使用其他文件名')
  writing.add(key)
  try {
    return await work()
  } finally {
    writing.delete(key)
  }
}
async function chooseVideo(p: Project, platform: string) {
  const { filePath } = await dialog.showSaveDialog(win, {
    defaultPath: safeName(p.name) + (platform === 'current' ? '' : '-' + platform) + '.mp4',
    filters: [{ name: 'MP4', extensions: ['mp4'] }],
  })
  if (filePath) checkDestination(filePath, '.mp4')
  return filePath
}
async function chooseBatch() {
  const { filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'createDirectory'],
    title: '选择批量导出目录',
  })
  return filePaths[0]
}
handle('app-version', () => app.getVersion())
// The renderer can only reference the last eligible official update.
let offered: { version: string; installer: Installer } | undefined
function currentInstaller(version: string) {
  if (!offered || offered.version !== version) throw Error('请重新检查更新')
  return offered.installer
}
handle('check-update', async () => {
  offered = undefined
  const result = await checkUpdate(app.getVersion())
  if (result.status === 'available' && result.installer)
    offered = { version: result.latest, installer: result.installer }
  return result
})
handle('download-installer', (version: string) => {
  const installer = currentInstaller(version)
  return shell.openExternal(releasePage + '/download/v' + version + '/' + installer.name)
})
handle('check-installer', (version: string) =>
  job('installer', async (signal) => {
    const installer = currentInstaller(version)
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: '选择已下载的 ' + installer.name,
      properties: ['openFile'],
      filters: [{ name: 'Cutflow 安装包', extensions: [extname(installer.name).slice(1)] }],
    })
    if (canceled || !filePaths.length) return null
    signal.throwIfAborted()
    const path = filePaths[0]
    if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || !(await verifyInstaller(path, installer, signal)))
      return 'mismatch'
    signal.throwIfAborted()
    if (currentInstaller(version) !== installer) throw Error('请重新检查更新')
    shell.showItemInFolder(path)
    return 'matched'
  }),
)
handle('open-releases', () => shell.openExternal(releasePage))
handle('export-queue', () => queue.list())
handle('queue-action', (action: QueueAction, id?: string) => {
  if (action === 'retry') {
    const item = queue.list().find((item) => item.id === id)
    if (item && item.mode !== 'batch') {
      checkDestination(item.path, '.mp4')
      if (writing.has(resolve(item.path).toLowerCase())) throw Error('此文件正在导出中')
    }
  }
  return queue.action(action, id)
})
handle('enqueue-export', (request: QueueRequest) =>
  job('export', async (signal) => {
    const { project, mode, quality, platform } = request
    const timeline = hydrate(project)
    checkQuality(quality)
    validateEncoding(request.encoding)
    if (!timeline.duration || !['movie', 'batch', 'flat'].includes(mode)) throw Error('无效的导出设置')
    delivery(project, platform)
    const path = mode === 'batch' ? await chooseBatch() : await chooseVideo(project, platform)
    signal.throwIfAborted()
    if (!path) return null
    return mode === 'batch'
      ? queue.enqueue(request, path)
      : withDestination(path, () => queue.enqueue(request, path))
  }),
)
handle('batch', (p: Project, q: Quality, id: string, encoding?: Encoding) =>
  job('export', async (signal) => {
    hydrate(p)
    checkQuality(q)
    validateEncoding(encoding)
    const dir = await chooseBatch()
    if (!dir) return null
    await checkSources(p, true, signal)
    return batchExport(p, dir, q, id, (v) => send('progress', v), signal, false, encoding)
  }),
)
handle(
  'export',
  (
    p: Project,
    quality: Quality,
    captions: Record<string, string>,
    platform: string = 'current',
    flatten: boolean = false,
    encoding?: Encoding,
  ) =>
    job('export', async (signal) => {
      const timeline = hydrate(p)
      const { template, project } = delivery(p, platform)
      checkQuality(quality)
      validateEncoding(encoding)
      if (!timeline.duration) throw Error('无效的导出设置')
      const filePath = await chooseVideo(p, platform)
      if (!filePath) return null
      signal.throwIfAborted()
      return withDestination(filePath, async () => {
        await checkSources(project, false, signal)
        await render(
          project,
          timeline,
          filePath,
          frameSize(project, quality),
          captions,
          (v) => send('progress', v),
          signal,
          { ...template, encoding },
        )
        if (flatten) {
          const path = filePath + '.' + randomUUID().slice(0, 8) + '.json'
          await writeFile(
            path,
            JSON.stringify(
              { clips: [{ src: basename(filePath) }], output: 'rendered-' + basename(filePath) },
              null,
              2,
            ),
            { flag: 'wx' },
          )
          return path
        }
        return filePath
      })
    }),
)
app.whenReady().then(async () => {
  await readSettings()
  void pruneAnalysisCache(analysisDir())
  protocol.handle('cutmedia', (request) => mediaResponse(request, paths))
  win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1060,
    minHeight: 700,
    backgroundColor: '#111214',
    title: 'Cutflow',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb(
      wc === win.webContents &&
        wc.getURL() === page &&
        permission === 'media' &&
        'mediaTypes' in details &&
        details.mediaTypes?.every((m) => m === 'audio') === true,
    )
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-prevent-unload', (e) => {
    if (
      dialog.showMessageBoxSync(win, {
        type: 'warning',
        message: '还有未保存的编辑或正在进行的任务，确定退出？',
        buttons: ['返回编辑', '退出'],
        cancelId: 0,
      }) === 1
    )
      e.preventDefault()
  })
  if (process.platform === 'darwin')
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
    )
  else Menu.setApplicationMenu(null)
  void win.loadURL(page)
})
app.on('window-all-closed', () => {
  background.abort()
  for (const job of jobs.values()) job.abort()
  void queue.shutdown().finally(() => app.quit())
})
