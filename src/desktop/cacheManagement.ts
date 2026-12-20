import { type Stats } from 'node:fs'
import { lstat, readdir, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { CacheType, CacheUsage } from '../core/preferences'
import { cacheKey } from './media/assets'
import { artifact } from './proxyCache'
import { clearTranscriptCache } from './transcription'

const matches = {
  proxies: artifact,
  segments: /^[a-f0-9]{64}\.(mp4|m4a|json)$/,
  proofs: /^[a-f0-9]{64}\.mp4$/,
  analysis: /^cutflow-(whisper|silence|scenes|speech)-v1-[a-f0-9]{64}\.json$/,
}
type Files = { paths: Iterable<string>; active: Iterable<string> }
export type Store = {
  dirs: Record<CacheType, string>
  busy: (kind: CacheType) => boolean
  files: () => Files
}
const regular = (stat: Stats) => stat.isFile() && stat.nlink === 1
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino

// Match by basename as well, so a symlinked /tmp or changed path casing
// cannot expose an asset to cleanup. Derived previews share the source hash.
async function protectedNames({ paths, active }: Files) {
  const assets = Array.from(new Set(active))
  const names = new Set([...paths, ...assets].map((x) => basename(x).toLowerCase()))
  for (let i = 0; i < assets.length; i += 32) {
    await Promise.all(
      assets.slice(i, i + 32).map(async (path) => {
        const key = await cacheKey(path).catch(() => undefined)
        if (key) names.add(key)
      }),
    )
  }
  return names
}

async function scan(
  store: Store,
  kind: CacheType,
  protect: Set<string>,
  remove: boolean,
): Promise<CacheUsage> {
  const dir = store.dirs[kind]
  const result = { kind, bytes: 0, retained: 0, files: 0, busy: store.busy(kind) }
  const root = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw Error('无法读取缓存目录，请检查文件夹权限')
  })
  if (!root) return result
  if (!root.isDirectory() || (process.getuid && (root.uid !== process.getuid() || root.mode & 0o022)))
    throw Error('缓存目录权限异常或指向其他目录，已跳过操作')
  if (remove && result.busy) throw Error('请等待正在使用此缓存的任务结束')
  if (remove && kind === 'analysis') {
    // Reuse the analysis cache generation barrier: old scans cannot write back.
    await clearTranscriptCache(dir)
    return result
  }
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !matches[kind].test(entry.name)) continue
    const path = join(dir, entry.name)
    const stat = await lstat(path).catch(() => undefined)
    if (!stat || !regular(stat)) continue
    const pinned = protect.has(entry.name) || protect.has(entry.name.slice(0, 64))
    result.bytes += stat.size
    result.files++
    if (pinned || result.busy) result.retained += stat.size
    if (!remove || pinned || store.busy(kind)) continue
    const [parent, now] = await Promise.all([lstat(dir), lstat(path)]).catch(() => [])
    if (
      !parent?.isDirectory() ||
      !same(parent, root) ||
      !now ||
      !regular(now) ||
      !same(now, stat) ||
      now.mtimeMs !== stat.mtimeMs ||
      now.atimeMs !== stat.atimeMs ||
      now.size !== stat.size ||
      store.busy(kind)
    )
      continue
    // A task can publish while the directory scan awaits I/O.
    const { paths, active } = store.files()
    if ([...paths, ...active].some((x) => basename(x).toLowerCase() === entry.name)) continue
    await unlink(path).catch(() => {}) // A busy file remains visible in the refreshed count.
  }
  return result
}

export async function inspectCaches(store: Store, remove?: CacheType): Promise<CacheUsage[]> {
  const protect = await protectedNames(store.files())
  if (remove) await scan(store, remove, protect, true)
  return Promise.all((Object.keys(matches) as CacheType[]).map((kind) => scan(store, kind, protect, false)))
}
