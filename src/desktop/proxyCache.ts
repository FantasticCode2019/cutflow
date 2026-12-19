import { randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

// Only completed artifacts produced by prepare() and filmstrip(). In
// particular, never match the UUID-suffixed files a running encoder owns.
export const artifact = /^[0-9a-f]{64}\.(?:mp4|smooth\.mp4|m4a|peaks|8x128x72\.jpg|poster\.jpg)$/
const regular = (s: Stats) => s.isFile() && s.nlink === 1
const lastUsed = (s: Stats) => Math.max(s.atimeMs, s.mtimeMs)
const unchanged = (a: Stats, b: Stats) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.atimeMs === b.atimeMs

export async function trimProxyCache(
  dir: string,
  protectedPaths: ReadonlySet<string>,
  maxBytes = 4 * 1024 ** 3,
): Promise<void> {
  if (!dir || !Number.isFinite(maxBytes) || maxBytes < 0) return
  const root = await lstat(dir).catch(() => undefined)
  if (!root?.isDirectory()) return
  // Protect by artifact name too, so aliases such as /tmp and /private/tmp
  // or different casing on Windows refer to the same active proxy.
  const active = new Set(Array.from(protectedPaths, (path) => basename(path).toLowerCase()))
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const candidates: { path: string; stat: Stats }[] = []
  let total = 0
  for (const entry of entries) {
    if (!entry.isFile() || !artifact.test(entry.name)) continue
    const path = join(dir, entry.name)
    const stat = await lstat(path).catch(() => undefined)
    if (!stat || !regular(stat)) continue
    total += stat.size
    if (!active.has(entry.name)) candidates.push({ path, stat })
  }
  if (total <= maxBytes) return
  candidates.sort((a, b) => lastUsed(a.stat) - lastUsed(b.stat) || b.stat.size - a.stat.size)
  for (const { path, stat } of candidates) {
    if (total <= maxBytes) break
    // A new export, playback or another cleanup may have touched this
    // candidate while the directory was being scanned.
    const now = await lstat(path).catch(() => undefined)
    if (!now || !regular(now) || !unchanged(stat, now) || protectedPaths.has(path)) continue
    try {
      await unlink(path)
      total -= stat.size
    } catch {
      // A busy Windows file or concurrent cleanup can be retried next time.
    }
  }
}

const maxJpeg = 1024 * 1024
const isPoster = (data: Buffer) =>
  data.length >= 5 &&
  data.length <= maxJpeg &&
  data.readUIntBE(0, 3) === 0xffd8ff &&
  data.readUInt16BE(data.length - 2) === 0xffd9
const dataUrl = (jpeg: Buffer) => 'data:image/jpeg;base64,' + jpeg.toString('base64')

async function readPoster(path: string) {
  const stat = await lstat(path)
  if (!regular(stat) || stat.size > maxJpeg) return
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await file.stat()
    if (!regular(actual) || !unchanged(stat, actual)) return
    const bytes = Buffer.alloc(stat.size)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    if (bytesRead === bytes.length && isPoster(bytes)) return bytes
  } finally {
    await file.close()
  }
}

async function storePoster(path: string, jpeg: Buffer, signal?: AbortSignal) {
  const existing = await lstat(path).catch(() => undefined)
  if (existing && !regular(existing)) return
  const temp = path + '.' + randomUUID()
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(jpeg)
    } finally {
      await file.close()
    }
    signal?.throwIfAborted()
    await rename(temp, path)
  } finally {
    await unlink(temp).catch(() => {})
  }
}

type Generate = () => Promise<Buffer | undefined>
async function loadPoster(dir: string, path: string, generate: Generate, signal?: AbortSignal) {
  await mkdir(dir, { recursive: true }).catch(() => {})
  const writable = (await lstat(dir).catch(() => undefined))?.isDirectory()
  const hit = writable && (await readPoster(path).catch(() => undefined))
  signal?.throwIfAborted()
  if (hit) return dataUrl(hit)
  const jpeg = await generate().catch(() => undefined)
  signal?.throwIfAborted()
  if (!jpeg || !isPoster(jpeg)) return
  if (writable) await storePoster(path, jpeg, signal).catch(() => {})
  signal?.throwIfAborted()
  return dataUrl(jpeg)
}

// Only coalesce requests sharing a cancellation lifetime. A cancelled
// import must not cancel a second, independent import of the same file.
const pending = new Map<string, { signal?: AbortSignal; task: Promise<string | undefined> }>()
export async function cachedPoster(
  dir: string,
  key: string,
  generate: Generate,
  signal?: AbortSignal,
): Promise<string | undefined> {
  signal?.throwIfAborted()
  if (!dir || !/^[0-9a-f]{64}$/.test(key)) throw Error('预览缓存编号无效')
  const path = resolve(dir, key + '.poster.jpg')
  const current = pending.get(path)
  if (current && current.signal === signal) return current.task
  const task = loadPoster(dir, path, generate, signal)
  pending.set(path, { signal, task })
  try {
    return await task
  } finally {
    if (pending.get(path)?.task === task) pending.delete(path)
  }
}
