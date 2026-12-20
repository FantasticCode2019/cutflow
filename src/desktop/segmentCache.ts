import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Encoder } from './macEncoding'
import { atomicWrite } from './projectStore'

export const segmentFolder = 'segments-v1'
const keyPattern = /^[a-f0-9]{64}$/

// A small receipt is committed last. If a process dies between the two
// renames, content verification makes that part a miss on the next attempt.
type Receipt = { key: string; sha256: string; encoder: Encoder }
async function digest(path: string, signal: AbortSignal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal, highWaterMark: 1024 * 1024 })) hash.update(chunk)
  return hash.digest('hex')
}

export async function fileIdentity(path: string) {
  const s = await lstat(path, { bigint: true })
  if (!s.isFile() || !s.size || s.nlink !== 1n) throw Error('分段缓存不是有效的独立文件')
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
}

async function checkRoot(path: string) {
  const info = await lstat(path)
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o022)))
    throw Error('分段缓存目录不可用，请检查权限或关闭分段续算')
  return [info.dev, info.ino].join(':')
}

// Only serialize publication, never the render itself. Desktop and CLI can
// finish the same cold key simultaneously, or one can exit mid-publication.
async function publishLock(path: string, signal: AbortSignal) {
  const deadline = Date.now() + 35_000
  while (true) {
    signal.throwIfAborted()
    try {
      const file = await open(path, 'wx', 0o600)
      return async () => {
        await file.close()
        await unlink(path).catch(() => {})
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const info = await lstat(path).catch(() => undefined)
      if (!info) continue
      if (!info.isFile() || info.nlink !== 1) throw Error('分段缓存写入锁异常')
      if (Date.now() > deadline) throw Error('分段缓存正在写入，请稍后重试')
      if (Date.now() - info.mtimeMs > 30_000) await unlink(path).catch(() => {})
      await delay(25, undefined, { signal })
    }
  }
}

export async function openSegmentCache(directory: string, signal: AbortSignal) {
  signal.throwIfAborted()
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const root = await checkRoot(directory)
  const used = new Map<string, string>()
  async function guard() {
    signal.throwIfAborted()
    if (root !== (await checkRoot(directory))) throw Error('分段缓存目录已改变，请重试')
  }
  async function verify() {
    await guard()
    for (const [path, id] of used) {
      signal.throwIfAborted()
      if ((await fileIdentity(path)) !== id) throw Error('导出期间分段缓存已改变，未发布成片，请重试')
    }
  }

  async function obtain(key: string, ext: 'mp4' | 'm4a', produce: (temp: string) => Promise<Encoder>) {
    if (!keyPattern.test(key)) throw Error('无效的分段标识')
    await guard()
    const path = join(directory, key + '.' + ext),
      record = join(directory, key + '.json')
    async function lookup() {
      const meta = await lstat(record).catch(() => undefined)
      if (meta?.isFile() && meta.nlink === 1 && meta.size < 1024) {
        const data: Receipt | undefined = await readFile(record, 'utf8')
          .then((s) => JSON.parse(s))
          .catch(() => undefined)
        if (
          data?.key === key &&
          ['software', 'videotoolbox'].includes(data.encoder) &&
          keyPattern.test(data.sha256)
        ) {
          const before = await fileIdentity(path).catch(() => undefined)
          if (
            before &&
            data.sha256 === (await digest(path, signal)) &&
            before === (await fileIdentity(path))
          ) {
            used.set(path, before)
            return { path, encoder: data.encoder, reused: true }
          }
        }
      }
    }
    const hit = await lookup()
    if (hit) return hit
    const temp = join(directory, '.' + randomUUID() + '.' + ext)
    try {
      const encoder = await produce(temp)
      const sha256 = await digest(temp, signal)
      await guard()
      const release = await publishLock(record + '.lock', signal)
      try {
        await guard()
        const winner = await lookup()
        if (winner) return winner
        // Never follow or replace a link at a cache destination.
        for (const file of [path, record]) {
          const info = await lstat(file).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== 'ENOENT') throw e
          })
          if (info && (!info.isFile() || info.nlink !== 1)) throw Error('分段缓存文件异常，已停止写入')
        }
        signal.throwIfAborted()
        await rename(temp, path)
        used.set(path, await fileIdentity(path))
        await atomicWrite(record, JSON.stringify({ key, sha256, encoder } satisfies Receipt))
        return { path, encoder, reused: false }
      } finally {
        await release()
      }
    } finally {
      await unlink(temp).catch(() => {})
    }
  }
  return { obtain, verify }
}
