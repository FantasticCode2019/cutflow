import { lstat, readFile, stat } from 'node:fs/promises'
import { dirname, extname, basename, join, resolve } from 'node:path'
import { remapAssetIds, restoreSteps, type SavedStep } from '../core/history'
import { checkProject, checkAssetCount } from '../core/document'
import { fromRecipe, recipeSources, recipeCaptionPath } from '../core/interchange'
import type { Asset, Project } from '../core/types'
import { retainRoles } from '../core/mediaRoles'
import { locateMedia, verifyLoaded, type Relink } from './projectMedia'
import { maxFileBytes } from './projectStore'
import { makeOffline } from './offlineMedia'
import { validMedia } from './assetRegistry'

// One import lifetime covers file reads, relinking, all media and final
// validation. If any stage fails DesktopJobs releases this batch only.
export async function openProject(
  file: string,
  registry: {
    registerOffline?(asset: Asset, signal: AbortSignal): void
    validatePaths?(files: string[]): Promise<void>
    ingest(files: string[], signal: AbortSignal, saved?: Asset[]): Promise<Asset[]>
  },
  chooseOriginal: Relink,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw Error('找不到工程文件，请重新选择工程')
  if (info.size > maxFileBytes) throw Error('工程文件过大')
  let p: Project & { undo?: SavedStep[] }
  try {
    p = JSON.parse(await readFile(file, { encoding: 'utf8', signal }))
  } catch {
    signal.throwIfAborted()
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
      srt = await readFile(path, { encoding: 'utf8', signal })
    }
    const unique = [...new Set(files)]
    const loaded = await registry.ingest(unique, signal)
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
  if (
    version === 2 ||
    version === 3 ||
    version === 4 ||
    version === 5 ||
    version === 6 ||
    version === 7 ||
    version === 8 ||
    version === 9 ||
    version === 10 ||
    version === 11
  )
    p.version = 1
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
  if (registry.validatePaths) await registry.validatePaths(p.assets.map((a) => a.path))
  const found = await locateMedia(p, validMedia, chooseOriginal, signal)
  if (!found) return null
  const ready = found.kept.filter((_, i) => found.files[i])
  const online = ready.length ? await registry.ingest(found.files.filter(Boolean), signal, ready) : []
  verifyLoaded(ready, online)
  let cursor = 0
  const loaded = found.kept.map((ref, i) => {
    if (found.files[i]) return online[cursor++]
    if (!registry.registerOffline) throw Error('此模式无法离线打开工程')
    const placeholder = makeOffline(ref)
    registry.registerOffline(placeholder, signal)
    return placeholder
  })
  loaded.forEach((a, i) => {
    if (a.kind === 'audio' && found.kept[i].recording === true) a.recording = true
  })
  const relinked =
    found.kept.length !== p.assets.length ||
    found.kept.some((a, i) => found.files[i] && a.path !== found.files[i])
  if (p.mediaRoles !== undefined && found.kept.length !== p.assets.length)
    p.mediaRoles = retainRoles(p, new Set(found.kept.map((a) => a.id)))
  p.assets = found.kept
  // Verify all saved references and snapshots before replacing their session IDs.
  checkProject({ ...p, assets: loaded.map((asset, i) => ({ ...asset, id: p.assets[i].id })) })
  const ids = new Map(p.assets.map((a, i) => [a.id, loaded[i].id]))
  remapAssetIds(p, ids)
  p.assets = loaded
  const { undo, ...project } = p
  return { project, history: restoreSteps(undo, project, ids), relinked }
}
