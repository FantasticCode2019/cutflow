import { basename, dirname, extname, relative, resolve, sep } from 'node:path'
import { checkAssetCount, blank, checkProject } from '../core/document'
import { openHistory, appendEdit } from '../core/editorHistory'
import { priorSteps, type Entry } from '../core/history'
import { checkTrackLocks } from '../core/trackLocks'
import { appendMedia, sourceSpans } from '../core/sequence'
import { withTranscript } from '../core/scriptEdits'
import { parseSrt, serializeSrt } from '../core/transcript'
import { editions, translationExport } from '../core/subtitleLibrary'
import { translationLanguages, type TranslationLanguage } from '../core/captionTranslation'
import type { Asset, Project } from '../core/types'
import { checkRole, mediaRoles } from '../core/mediaRoles'
import { validMedia } from '../desktop/assetRegistry'
import { probe } from '../desktop/media/assets'
import { mediaFingerprint, checkSources } from '../desktop/projectMedia'
import { openProject } from '../desktop/openProject'
import { canOpenOffline } from '../desktop/offlineMedia'
import { projectText } from '../desktop/projectStore'
import { CliError, fileName, invalid, object, readText, stamp, text, type Outputs } from './io'

export async function ingest(files: string[], signal: AbortSignal, saved?: Asset[]) {
  checkAssetCount(files.length)
  const assets: Asset[] = []
  for (const [i, path] of files.entries()) {
    signal.throwIfAborted()
    const file = resolve(path)
    if (!validMedia(file)) invalid('不支持的本地素材 · ' + path)
    const asset = await probe(file, signal)
    asset.fingerprint = await mediaFingerprint(file)
    if (saved) asset.id = saved[i].id
    assets.push(asset)
  }
  return assets
}
export function describeAsset(a: Asset, index: number) {
  const { id, path, name, kind, duration, width, height, hasAudio, fps, still } = a
  return {
    ref: '@' + (index + 1),
    id,
    path,
    name,
    kind,
    duration,
    width,
    height,
    hasAudio,
    fps,
    still: !!still,
    ...(a.gif && { gif: true }),
  }
}
export function describe(p: Project, full = false) {
  const t = checkProject(p)
  const roles = mediaRoles(p)
  return {
    name: p.name,
    revision: p.revision,
    ratio: p.ratio,
    fps: p.fps ?? 30,
    duration: t.duration,
    sourceDuration: t.sourceDuration,
    assets: p.assets.map((a, i) => ({
      ...describeAsset(a, i),
      ...(a.kind === 'video' && { role: roles.get(a.id) ?? 'broll' }),
    })),
    sequence: p.sequence,
    trackLocks: p.trackLocks ?? [],
    clips: t.clips.length,
    operations: p.operations.length,
    pending: p.operations.filter((o) => o.status === 'pending').length,
    captions: t.captions.length,
    versions: p.versions?.map(({ name, id }) => ({ name, id })) ?? [],
    ...(full ? { timeline: t, steps: p.operations, transcript: p.transcript ?? [], ranges: p.ranges } : {}),
  }
}
export interface Session {
  project: Project
  history: Entry[]
  source?: string
  version?: string
  portable?: boolean
}
export function create(name: string): Session {
  return { project: { ...blank(), name: text(name, '工程名称') }, history: [] }
}
export async function load(
  source: string,
  signal: AbortSignal,
  revision?: number,
  workspace?: import('./workspace').Workspace,
  allowOffline = false,
): Promise<Session> {
  source = resolve(source)
  if (!['.cutflow', '.json'].includes(extname(source).toLowerCase()))
    invalid('工程需为 .cutflow 或 ffmpeg-skill .json')
  const version = await stamp(source)
  if (!version) throw new CliError('NOT_FOUND', '找不到工程 · ' + source)
  let portable = false
  if (workspace) fileName(source, '.cutflow')
  const registry = {
    // Offline placeholders carry metadata only. Render input selection still
    // requires every decoded asset to be online before an output is staged.
    registerOffline: allowOffline ? () => {} : undefined,
    validatePaths: workspace ? (files: string[]) => workspace.media(files) : undefined,
    async ingest(files: string[], s: AbortSignal, saved?: Asset[]) {
      if (saved)
        portable = files.some((path) =>
          /^media\/\d{4}\.[a-z0-9]{1,8}$/.test(relative(dirname(source), path).split(sep).join('/')),
        )
      return ingest(files, s, saved)
    },
  }
  const doc = await openProject(
    source,
    registry,
    async (path, changed, _required, ref) => {
      if (allowOffline && canOpenOffline(ref)) return 'offline'
      throw new CliError(
        'MEDIA_MISSING',
        (changed ? '素材已变化，请先在客户端重新关联 · ' : '找不到工程素材 · ') + path,
      )
    },
    signal,
  )
  if (!doc) throw Error('工程加载失败')
  if (revision !== undefined && doc.project.revision !== revision)
    throw new CliError(
      'CONFLICT',
      '工程版本已变化，预期 ' + revision + '，磁盘为 ' + doc.project.revision + '，请重新读取后再试',
      3,
    )
  if (version !== (await stamp(source))) throw new CliError('CONFLICT', '工程版本已变化，请重新读取后再试', 3)
  return { ...doc, source, version, portable }
}
export async function addInputs(p: Project, inputs: unknown, base: string, signal: AbortSignal) {
  if (!Array.isArray(inputs) || !inputs.length) invalid('请提供素材路径数组')
  const rows = inputs.map((value): Record<string, unknown> & { path: string } => {
    const row =
      typeof value === 'string'
        ? { path: value }
        : object(value, '素材', ['path', 'in', 'out', 'library', 'role'])
    if (row.library !== undefined && typeof row.library !== 'boolean') invalid('library 必须为布尔值')
    return { ...row, path: resolve(base, text(row.path, '素材路径')) }
  })
  checkAssetCount(p.assets.length + rows.length)
  const assets = await ingest(
    rows.map((v) => v.path),
    signal,
  )
  const videos: Asset[] = []
  const ranges: { in: number; out: number }[] = []
  let trimmed = false
  let roles = p.mediaRoles
  for (const [i, a] of assets.entries()) {
    const r = rows[i]
    if (r.role !== undefined) {
      checkRole(a, r.role)
      if (roles === p.mediaRoles) roles = { ...p.mediaRoles }
      roles![a.id] = r.role
    }
    const range = r.in !== undefined || r.out !== undefined
    if (a.kind === 'audio' || r.library || r.role === 'sticker' || r.role === 'broll') {
      if (range) invalid('仅主轨视频可设置 in / out')
      continue
    }
    if (range) trimmed = true
    if (
      (r.in !== undefined && typeof r.in !== 'number') ||
      (r.out !== undefined && typeof r.out !== 'number')
    )
      invalid('in / out 需要秒数')
    videos.push(a)
    ranges.push({ in: r.in ?? 0, out: r.out ?? a.duration })
  }
  const change = appendMedia(p, videos)
  if (trimmed)
    change.ranges = [...sourceSpans(p).map(({ in: start, out }) => ({ in: start, out })), ...ranges]
  const next = { ...p, ...change, assets: p.assets.concat(assets), ...(roles && { mediaRoles: roles }) }
  checkProject(next)
  return next
}
export async function importSrt(p: Project, file: string, signal: AbortSignal) {
  if (!/\.(srt|vtt)$/i.test(file) && file !== '-') invalid('请指定 SRT、VTT 或 -')
  const cues = parseSrt(await readText(file, signal, 8 * 1024 * 1024))
  return { ...p, ...withTranscript(p, cues) }
}
export function srt(p: Project, language?: string) {
  if (language !== undefined) {
    if (!Object.hasOwn(translationLanguages, language)) invalid('不支持该目标语言')
    const target = language as TranslationLanguage
    p = translationExport(p, editions(p).sets.get(target)!.translations, target)
  }
  const cues = checkProject(p).captions
  if (!cues.length) throw Error('没有可导出的字幕')
  return serializeSrt(cues)
}
export function updated(doc: Session, next: Project, action: string, undo = false): Session {
  const { project: p, history } = doc
  if (undo) {
    const previous = history.at(-1)
    if (!previous) throw Error('没有可撤销的操作')
    next = { ...previous.project, trackLocks: p.trackLocks, assistant: p.assistant }
  }
  const after = checkProject(next)
  if (p.trackLocks?.length) checkTrackLocks(new Set(p.trackLocks), p, checkProject(p), next, after)
  // An undo snapshot is a complete project. Merging it as a patch would
  // resurrect missing optional fields, e.g. roles for a removed sticker.
  if (undo) return { ...doc, project: { ...next, revision: p.revision + 1 }, history: history.slice(0, -1) }
  const state = appendEdit(openHistory(p, '修改前', history), next, action)
  const project = { ...state.history.at(-1)!.project, assistant: next.assistant, trackLocks: next.trackLocks }
  return { ...doc, project, history: state.history.slice(0, -1) }
}
export async function save(doc: Session, path: string, out: Outputs, signal: AbortSignal) {
  const file = fileName(path, '.cutflow')
  const { project, history } = doc
  checkProject(project)
  await checkSources(project, true, signal)
  const original = doc.source === file ? doc.version : undefined
  const data =
    doc.portable && dirname(file) === dirname(doc.source!)
      ? {
          ...project,
          assets: project.assets.map((a) => {
            const rel = relative(dirname(file), a.path).split(sep).join('/')
            return /^media\/\d{4}\.[a-z0-9]{1,8}$/.test(rel) ? { ...a, path: rel } : a
          }),
        }
      : project
  const steps = priorSteps([...history, { project, action: 'CLI' }])
  await out.write(file, projectText(data, steps), original)
  return file
}
export const projectName = (path: string) => basename(path, extname(path))
