import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdir, mkdtemp, stat, readdir, unlink, utimes } from 'node:fs/promises'
import type { Project } from '../core/types'
import { checkProject, serialize } from '../core/document'
import { batchProjects, delivery } from '../core/delivery'
import { frameSize, type Quality } from '../core/bridge'
import { binary, render, probe } from './media'

export async function batchExport(
  p: Project,
  folder: string,
  quality: Quality,
  id: string,
  progress: (v: number) => void,
  signal: AbortSignal,
) {
  const jobs = batchProjects(delivery(p, id).project)
  if (!jobs.length) throw Error('请先导入视频')
  const dir = await mkdtemp(join(folder, 'Cutflow-'))
  for (const [i, doc] of jobs.entries()) {
    signal.throwIfAborted()
    const name = doc.name
      .replace(/\.[^.]+$/, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .slice(0, 80)
    const file = join(dir, String(i + 1).padStart(3, '0') + '-' + name + '.mp4')
    try {
      await render(
        doc,
        checkProject(doc),
        file,
        frameSize(doc, quality),
        {},
        (v) => progress((i + v) / jobs.length),
        signal,
        delivery(doc, id).template,
      )
    } catch (e) {
      signal.throwIfAborted()
      throw Error(
        `第 ${i + 1} 个素材 ${doc.name} 失败。已完成 ${i} 个，保存在 ${dir}。${(e as Error).message}`,
      )
    }
  }
  return dir
}

async function pruneProofs(dir: string, keep: string) {
  const files = await Promise.all(
    (await readdir(dir))
      .filter((f) => /^[a-f0-9]{64}\.mp4$/.test(f))
      .map(async (f) => {
        const file = join(dir, f)
        return { file, ...(await stat(file)) }
      }),
  )
  let size = 0
  for (const f of files.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
    size += f.size
    if (size > 1024 ** 3 && f.file !== keep) await unlink(f.file).catch(() => {})
  }
}
export async function proof(
  p: Project,
  dir: string,
  frames: Record<string, string>,
  progress: (v: number) => void,
  signal: AbortSignal,
  platform = 'current',
  quality: Quality = 720,
) {
  signal.throwIfAborted()
  if (quality !== 720 && quality !== 1080) throw Error('无效的预览尺寸')
  const { project, template } = delivery(p, platform)
  const t = checkProject(project)
  const size = frameSize(project, 360)
  const target = frameSize(project, quality)
  const scale = Math.max(size.width, size.height) / Math.max(target.width, target.height)
  const hash = createHash('sha256')
    // Older proofs used microsecond timestamps before frame resampling.
    .update('video-clock-v2')
    .update(binary('ffmpeg'))
    .update(JSON.stringify({ platform, quality, template, size }))
    .update(serialize({ ...project, revision: 0, name: '', transcript: undefined, versions: undefined }))
  for (const asset of p.assets) {
    signal.throwIfAborted()
    const info = await stat(asset.path)
    hash.update(JSON.stringify([info.size, info.mtimeMs]))
  }
  for (const [key, data] of Object.entries(frames)) hash.update(key).update(data)
  await mkdir(dir, { recursive: true })
  const path = join(dir, hash.digest('hex') + '.mp4')
  const result = await stat(path)
    .then(() => probe(path))
    .catch(() => undefined)
  signal.throwIfAborted()
  if (
    result?.hasAudio &&
    result.kind === 'video' &&
    result.width === size.width &&
    result.height === size.height &&
    Math.abs(result.duration - t.duration) < 0.1
  ) {
    const now = new Date()
    await utimes(path, now, now).catch(() => {})
    progress(1)
    return path
  }
  await render(project, t, path, size, frames, progress, signal, { ...template, preview: { scale } })
  await pruneProofs(dir, path).catch(() => {})
  return path
}
