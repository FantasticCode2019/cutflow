import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, open, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { checkProject, serialize } from '../core/document'
import type { Asset, Project } from '../core/types'
import { checkSources, mediaFingerprint } from './projectMedia'

type Copy = {
  source: string
  relative: string
  fingerprint: string
  size: number
  mtimeMs: number
}

export async function packageProject(
  p: Project,
  parent: string,
  progress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  progress(0)
  checkProject(p)
  await checkSources(p, true, signal)
  const { assets, copyTo } = await planMediaCopies(p.assets, signal)
  const data = serialize({ ...p, assets })
  if (Buffer.byteLength(data) > 16 * 1024 * 1024) throw Error('工程文件超过 16 MB，请精简保存的方案再试')
  signal.throwIfAborted()
  const dir = await mkdtemp(join(resolve(parent), 'Cutflow-'))
  try {
    await copyTo(dir, progress)
    // Publish the document only when every relative reference is usable.
    const project = join(dir, 'project.cutflow')
    await writeFile(project, data, { flag: 'wx', signal })
    signal.throwIfAborted()
    progress(1)
    return project
  } catch (error) {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    throw error
  }
}

export async function planMediaCopies(input: Asset[], signal: AbortSignal) {
  // Different files can share a name or even a sampled fingerprint. Only
  // reuse a copy for references to the same original, preserving every ID.
  const copies = new Map<string, Copy>()
  const assets: Asset[] = []
  let total = 0
  for (const asset of input) {
    signal.throwIfAborted()
    const source = await realpath(asset.path)
    let copy = copies.get(source)
    if (!copy) {
      const ext = extname(asset.path).toLowerCase()
      const info = await stat(source)
      if (!/^\.[a-z0-9]{1,8}$/.test(ext) || !info.isFile() || !info.size)
        throw Error('无法打包素材：' + asset.name)
      copy = {
        source,
        relative: 'media/' + String(copies.size + 1).padStart(4, '0') + ext,
        fingerprint: asset.fingerprint ?? (await mediaFingerprint(source)),
        size: info.size,
        mtimeMs: info.mtimeMs,
      }
      copies.set(source, copy)
      total += copy.size
    }
    assets.push({ ...asset, path: copy.relative, fingerprint: copy.fingerprint })
  }
  async function copyTo(dir: string, progress: (fraction: number) => void) {
    await mkdir(join(dir, 'media'))
    let bytes = 0,
      sent = 0
    for (const copy of copies.values()) {
      signal.throwIfAborted()
      const dest = join(dir, copy.relative)
      const output = await open(dest, 'wx')
      try {
        const input = createReadStream(copy.source, { signal, highWaterMark: 1024 * 1024 })
        for await (const chunk of input) {
          await output.writeFile(chunk)
          bytes += chunk.length
          const fraction = Math.min(0.99, bytes / total)
          if (fraction - sent >= 0.005) progress((sent = fraction))
          signal.throwIfAborted()
        }
      } finally {
        await output.close()
      }
      const info = await stat(copy.source)
      if (
        info.size !== copy.size ||
        info.mtimeMs !== copy.mtimeMs ||
        (await mediaFingerprint(dest)) !== copy.fingerprint
      )
        throw Error('打包期间素材发生变化或复制不完整：' + copy.relative)
    }
  }
  return { assets, copyTo, total }
}
