import { usedAssets } from '../core/document'
import { createHash } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, win32 } from 'node:path'
import type { Asset, Project } from '../core/types'

// Bounded reads keep opening a large recording independent of its length.
// Small files are sampled in full. This detects replacements, not tampering.
export async function mediaFingerprint(path: string) {
  const size = (await stat(path)).size
  const chunk = 65536
  const hash = createHash('sha256').update(String(size) + ':')
  const file = await open(path, 'r')
  try {
    const bytes = Buffer.alloc(Math.min(size, chunk * 3))
    const offsets = size <= chunk * 3 ? [0] : [0, Math.floor((size - chunk) / 2), size - chunk]
    for (const offset of offsets) {
      const length = offsets.length === 1 ? size : chunk
      let done = 0
      while (done < length) {
        const { bytesRead } = await file.read(bytes, done, length - done, offset + done)
        if (!bytesRead) throw Error('素材读取中断，请重试')
        done += bytesRead
      }
      hash.update(bytes.subarray(0, length))
    }
    return hash.digest('hex')
  } finally {
    await file.close()
  }
}

export type Relink = (path: string, changed: boolean, required: boolean, ref: Asset) => Promise<string | null>

export async function locateMedia(
  p: Project,
  valid: (path: string) => boolean,
  choose: Relink,
  signal: AbortSignal,
) {
  const folders = new Map<string, string>()
  const relinked = new Map<string, string>()
  const used = usedAssets(p)
  const kept: Asset[] = []
  const files: string[] = []
  for (const ref of p.assets) {
    signal.throwIfAborted()
    if (
      typeof ref.path !== 'string' ||
      !ref.path ||
      (ref.fingerprint !== undefined &&
        (typeof ref.fingerprint !== 'string' ||
          !/^[0-9a-f]{64}$/.test(ref.fingerprint) ||
          !(ref.duration > 0)))
    )
      throw Error('工程素材信息错误')
    const matches = async (path: string) => {
      if (
        !isAbsolute(path) ||
        !valid(path) ||
        !(await stat(path).then(
          (s) => s.isFile(),
          () => false,
        ))
      )
        return 'missing'
      if (ref.fingerprint && (await mediaFingerprint(path)) !== ref.fingerprint) return 'changed'
      return 'ok'
    }
    const status = await matches(ref.path)
    let file = ref.path
    if (status !== 'ok') {
      const folder = win32.dirname(ref.path)
      const next = folders.get(folder)
      const candidate =
        relinked.get(ref.path) ?? (next && ref.fingerprint ? join(next, win32.basename(ref.path)) : undefined)
      if (candidate && (await matches(candidate)) === 'ok') file = candidate
      else {
        const required = used.has(ref.id)
        const selected = await choose(ref.path, status === 'changed', required, ref)
        signal.throwIfAborted()
        if (!selected) return null
        if (selected === 'skip' && !required) continue
        if (selected === 'offline') {
          // Preserve ordering without ever treating the stored path as an input.
          kept.push(ref)
          files.push('')
          continue
        }
        if ((await matches(selected)) !== 'ok')
          throw Error('所选文件与工程记录不匹配，请选择原始素材：' + win32.basename(ref.path))
        file = selected
        folders.set(folder, dirname(file))
        relinked.set(ref.path, file)
      }
    }
    kept.push(ref)
    files.push(file)
  }
  return { kept, files }
}

export function verifyLoaded(refs: Asset[], loaded: Asset[]) {
  refs.forEach((ref, i) => {
    if (
      ref.fingerprint &&
      (loaded[i].fingerprint !== ref.fingerprint || Math.abs(loaded[i].duration - ref.duration) > 0.001)
    )
      throw Error('素材内容或时长与保存时不同：' + loaded[i].name)
  })
}

async function* unavailableSources(p: Project, all: boolean, signal?: AbortSignal) {
  const used = usedAssets(p, false)
  for (const asset of p.assets) {
    signal?.throwIfAborted()
    if (!all && !used.has(asset.id)) continue
    if (asset.offline) {
      yield asset
      continue
    }
    const actual = await mediaFingerprint(asset.path).catch(() => null)
    signal?.throwIfAborted()
    if (!actual || (asset.fingerprint && actual !== asset.fingerprint)) yield asset
  }
}

// The checklist reports all affected IDs. Exports still stop at the first
// unavailable file, even if the same project passed a previous review.
export async function checkRecipeSources(p: Project, signal: AbortSignal) {
  const ids: string[] = []
  for await (const asset of unavailableSources(p, false, signal)) ids.push(asset.id)
  return ids
}

export async function checkSources(p: Project, all = false, signal?: AbortSignal) {
  for await (const asset of unavailableSources(p, all, signal)) {
    if (asset.offline) throw Error('素材离线，请先重新连接 · ' + asset.name)
    throw Error('素材已移动或内容已变更，请保存工程后重新打开并关联原片：' + basename(asset.path))
  }
}
