import { randomUUID } from 'node:crypto'
import { lstat, opendir } from 'node:fs/promises'
import { isAbsolute, join, resolve, win32 } from 'node:path'
import { checkAssetCount } from '../core/document'
import type { Asset } from '../core/types'
import { extensions, validMedia } from './assetRegistry'
import { HZ } from './media/format'
import { mediaFingerprint } from './projectMedia'
import { checkStillSize, stillDuration, stillFormat, stillFps } from './stills'

const audioExtensions = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac'])
const local = (path: string) =>
  typeof path === 'string' && !/^[\\/]{2}|\p{Cc}|(?:^|[\\/])\.\.?(?:[\\/]|$)/u.test(path)

// A saved path is a reference only. Projects can move between Windows and
// macOS. Missing originals need not be accessible from the current platform.
function metadata(ref: Asset) {
  if (
    !ref ||
    !local(ref.path) ||
    !(ref.path.startsWith('/') || /^[a-z]:[\\/]/i.test(ref.path)) ||
    /[\\/]$/.test(ref.path) ||
    typeof ref.fingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/.test(ref.fingerprint) ||
    !Number.isFinite(ref.duration) ||
    !Number.isSafeInteger(Math.round(ref.duration * HZ)) ||
    Math.round(ref.duration * HZ) < 1 ||
    (ref.recording !== undefined && typeof ref.recording !== 'boolean')
  )
    return
  const name = win32.basename(ref.path)
  const ext = win32.extname(name).slice(1).toLowerCase()
  if (!extensions.includes(ext) || name.includes(':')) return
  const still = !!stillFormat(name)
  const gif = ext === 'gif'
  const image = still || gif
  // Only the old, metadata-free record qualifies for inference. Never silently
  // replace invalid values in a newer record with plausible dimensions.
  const legacy = [ref.kind, ref.width, ref.height, ref.fps, ref.hasAudio, ref.still, ref.gif].every(
    (value) => value === undefined,
  )
  const kind = legacy ? (ref.recording || audioExtensions.has(ext) ? 'audio' : 'video') : ref.kind
  const audio = kind === 'audio'
  const width = legacy ? (audio ? 0 : 1920) : ref.width
  const height = legacy ? (audio ? 0 : 1080) : ref.height
  const fps = legacy ? (audio ? 0 : stillFps) : ref.fps
  const hasAudio = legacy ? !image : ref.hasAudio
  if (
    (!legacy &&
      ((ref.still === undefined ? false : ref.still) !== still ||
        (ref.gif === undefined ? false : ref.gif) !== gif)) ||
    (ref.recording && !audio) ||
    typeof hasAudio !== 'boolean' ||
    (audio && (!hasAudio || image || width !== 0 || height !== 0 || fps !== 0)) ||
    (image && hasAudio) ||
    (still && (ref.duration !== stillDuration || fps !== stillFps))
  )
    return
  if (!audio) {
    if (
      kind !== 'video' ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > 65535 ||
      height > 65535 ||
      !Number.isFinite(fps) ||
      fps < 0 ||
      (gif &&
        (!fps || ref.duration > 120 || width > 4096 || height > 4096 || width * height > 4096 * 1024)) ||
      !Number.isSafeInteger(Math.ceil(fps * ref.duration))
    )
      return
    if (still) {
      try {
        checkStillSize(width, height)
      } catch {
        return
      }
    }
  }
  return {
    name,
    path: ref.path,
    fingerprint: ref.fingerprint,
    duration: ref.duration,
    kind,
    width,
    height,
    fps,
    hasAudio,
    ...(still && { still: true }),
    ...(gif && { gif: true }),
    ...(ref.recording && { recording: true }),
  }
}

export function canOpenOffline(ref: Asset): boolean {
  return !!metadata(ref)
}

export function makeOffline(ref: Asset): Asset {
  const data = metadata(ref)
  if (!data) throw Error('素材缺少可靠的指纹、时长或媒体信息，请先关联原件')
  // No saved identifier, poster, playable URL, waveform or GIF frame table
  // crosses into the renderer. The registry must not publish a path for this ID.
  return { ...data, id: randomUUID(), offline: true, url: '' }
}

async function fingerprint(file: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const before = await lstat(file, { bigint: true })
  if (!before.isFile() || !before.size) return
  const value = await mediaFingerprint(file)
  signal.throwIfAborted()
  const after = await lstat(file, { bigint: true })
  if (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
  )
    return value
}

// The decoder selects image demuxers by extension. Ordinary container files
// may be renamed freely. JPEG's .jpg and .jpeg spellings are interchangeable.
const format = (path: string) =>
  stillFormat(path) ?? (win32.extname(path).toLowerCase() === '.gif' ? 'gif' : 'media')

export async function validateOfflineReplacement(
  asset: Asset,
  path: string,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted()
  if (!asset.offline || !canOpenOffline(asset)) throw Error('请选择待重新关联的离线素材')
  if (!local(path) || !validMedia(path) || format(asset.path) !== format(path))
    throw Error('请为离线素材选择格式匹配的本地原件')
  const actual = await fingerprint(path, signal).catch(() => undefined)
  signal.throwIfAborted()
  if (actual !== asset.fingerprint) throw Error('所选文件与工程记录不匹配，请选择原始素材')
}

// Bound traversal separately from fingerprint I/O. opendir streams a large
// folder without allocating an array for every file before checking the limit.
const maxDepth = 16
const maxEntries = 20_000
const maxFiles = 8_192
const tooLarge = () => Error('搜索范围过大，请选择更具体的素材文件夹')
const fileName = (path: string) => win32.basename(path).normalize('NFC').toLowerCase()

export async function matchOffline(assets: Asset[], directory: string, signal: AbortSignal) {
  signal.throwIfAborted()
  checkAssetCount(assets.length)
  const missing = assets.filter((asset) => asset.offline)
  if (!missing.length) return []
  if (!missing.every(canOpenOffline)) throw Error('离线素材记录无效')
  if (!local(directory) || !isAbsolute(directory) || !(await lstat(resolve(directory))).isDirectory())
    throw Error('请选择本地素材文件夹，不能选择链接')

  const names = new Set(missing.map((a) => fileName(a.path)))
  const named: string[] = [],
    other: string[] = []
  let visited = 0
  async function scan(dir: string, depth: number) {
    signal.throwIfAborted()
    if (depth > maxDepth) throw tooLarge()
    if (depth && !(await lstat(dir)).isDirectory()) return
    for await (const entry of await opendir(dir)) {
      signal.throwIfAborted()
      if (++visited > maxEntries) throw tooLarge()
      if (entry.isSymbolicLink()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        try {
          await scan(path, depth + 1)
        } catch (error) {
          if (!['ENOENT', 'EPERM', 'EACCES', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
            throw error
        }
      } else if (entry.isFile() && local(path) && validMedia(path)) {
        const bucket = names.has(fileName(path)) ? named : other
        bucket.push(path)
      }
    }
  }
  await scan(directory, 0)
  signal.throwIfAborted()

  // Read each candidate once. Search all expected names before trying
  // renamed files, keeping matching names distinct for duplicate originals.
  const key = (hash: string, path: string) => hash + ':' + format(path)
  const candidates = new Map(missing.map((a) => [key(a.fingerprint!, a.path), new Map<string, string>()]))
  let remaining = candidates.size
  let read = 0
  for (const files of [named, other]) {
    for (const path of files.sort()) {
      signal.throwIfAborted()
      if (files === other && !remaining) break
      if (++read > maxFiles) throw tooLarge()
      const hash = await fingerprint(path, signal).catch(() => undefined)
      signal.throwIfAborted()
      if (!hash) continue
      const matches = candidates.get(key(hash, path))
      if (!matches) continue
      if (!matches.size) remaining--
      const name = fileName(path)
      if (!matches.has(name)) matches.set(name, path)
    }
  }
  const result: { id: string; path: string }[] = []
  for (const asset of missing) {
    const matches = candidates.get(key(asset.fingerprint!, asset.path))!
    const path = matches.get(fileName(asset.path)) ?? matches.values().next().value
    if (path) result.push({ id: asset.id, path })
  }
  return result
}
