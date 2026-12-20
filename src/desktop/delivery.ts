import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdir, mkdtemp, stat, readdir, unlink, utimes } from 'node:fs/promises'
import type { Project } from '../core/types'
import { editFps } from '../core/editClock'
import { checkProject } from '../core/document'
import { batchProjects, delivery } from '../core/delivery'
import { frameClock, projectEncoding, type Encoding } from '../core/encoding'
import { checkQuality, frameSize, type Quality } from '../core/frameSize'
import { binary, run } from './media/runtime'
import { render } from './media/render'
import { renderInputs, requireOnline } from './media/renderInputs'
import { proofPlan, type ProofStats } from '../core/proof'
import { graphicCues } from '../core/graphics'
import { joinProofs } from './proofMux'
import { checkSources } from './projectMedia'

export function batchFile(dir: string, i: number, title: string) {
  const name = title
    .replace(/\.[^.]+$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 80)
  return join(dir, String(i + 1).padStart(3, '0') + '-' + name + '.mp4')
}

export async function batchExport(
  p: Project,
  folder: string,
  quality: Quality,
  id: string,
  progress: (v: number) => void,
  signal: AbortSignal,
  background = false,
  encoding?: Encoding,
  batchInputs?: string[],
  onMovie?: (path: string) => void,
) {
  checkQuality(quality)
  const settings = projectEncoding(p, encoding)
  const jobs = batchProjects(delivery(p, id).project, batchInputs)
  if (!jobs.length) throw Error('请先导入视频')
  requireOnline(
    jobs.flatMap((doc) => doc.assets),
    '批量导出',
  )
  const dir = await mkdtemp(join(folder, 'Cutflow-'))
  for (const [i, doc] of jobs.entries()) {
    signal.throwIfAborted()
    const file = batchFile(dir, i, doc.name)
    try {
      await render(
        doc,
        checkProject(doc),
        file,
        frameSize(doc, quality),
        {},
        (v) => progress((i + v) / jobs.length),
        signal,
        { ...delivery(doc, id).template, background, encoding: settings },
      )
      onMovie?.(file)
    } catch (e) {
      signal.throwIfAborted()
      throw Error(
        `第 ${i + 1} 个素材 ${doc.name} 失败。已完成 ${i} 个，保存在 ${dir}。${(e as Error).message}`,
      )
    }
  }
  return dir
}

async function pruneProofs(dir: string, keep: string, visible?: string) {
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
    if (size > 1024 ** 3 && f.file !== keep && f.file !== visible) await unlink(f.file).catch(() => {})
  }
}

async function sourceVersion(file: string) {
  const { dev, ino, size, mtimeNs, ctimeNs } = await stat(file, { bigint: true })
  return [dev, ino, size, mtimeNs, ctimeNs].join(':')
}

function validProofDuration(
  video: { time_base: string; duration_ts: number; avg_frame_rate: string },
  count: number,
  fps: number,
) {
  const [n, d] = video.time_base.split('/').map(Number)
  const [r, s] = video.avg_frame_rate.split('/').map(Number)
  return Math.abs((video.duration_ts * n) / d - count / fps) < 1e-6 && Math.abs(r / s - fps) < 1e-6
}

async function cached(
  path: string,
  size: { width: number; height: number },
  count: number,
  intermediate: boolean,
  signal: AbortSignal,
  fps: number,
  samples: number,
) {
  signal.throwIfAborted()
  try {
    if (!(await stat(path)).isFile()) return false
    const info = await run(
      'ffprobe',
      [
        '-protocol_whitelist',
        'file',
        '-show_entries',
        'stream=codec_name,time_base,start_pts,duration_ts,nb_frames,width,height,avg_frame_rate',
        '-of',
        'json',
        '-i',
        path,
      ],
      { signal },
    )
    const [v, a] = JSON.parse(info.toString()).streams
    if (
      v?.codec_name !== 'h264' ||
      a?.codec_name !== (intermediate ? 'alac' : 'aac') ||
      v.width !== size.width ||
      v.height !== size.height ||
      Number(v.nb_frames) !== count ||
      v.start_pts !== 0 ||
      a.start_pts !== 0 ||
      a.time_base !== '1/48000' ||
      a.duration_ts !== samples ||
      !validProofDuration(v, count, fps)
    )
      return false
    const now = new Date()
    await utimes(path, now, now).catch(() => {})
    return true
  } catch {
    signal.throwIfAborted()
    return false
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
  selection?: [number, number],
  report?: (stats: ProofStats) => void,
  warming?: { visible?: string },
) {
  signal.throwIfAborted()
  checkQuality(quality)
  const { project, template } = delivery(p, platform)
  const plan = proofPlan(checkProject(project), selection, template)
  const size = frameSize(project, 360)
  const target = frameSize(project, quality)
  const scale = Math.max(size.width, size.height) / Math.max(target.width, target.height)
  const base = createHash('sha256')
    .update('proof-grid-v2')
    .update(binary('ffmpeg'))
    .update(JSON.stringify({ platform, quality, template, ratio: project.ratio, size, scale }))
  const clock = frameClock(projectEncoding(project).fps)
  const ids = plan.parts.map((part) => renderInputs(project.assets, part.timeline, clock, part.window).ids)
  const used = new Set(ids.flatMap((set) => [...set]))
  const assets = project.assets.filter((a) => used.has(a.id))
  requireOnline(assets, selection ? '预览选区' : '全片预览')
  const versions = new Map<string, { path: string; version: string }>()
  const sources = new Map<string, string>()
  for (const a of assets) {
    signal.throwIfAborted()
    const version = await sourceVersion(a.path)
    versions.set(a.id, { path: a.path, version })
    sources.set(
      a.id,
      JSON.stringify([
        a.id,
        a.path,
        a.fingerprint,
        a.width,
        a.height,
        a.duration,
        a.still,
        a.hasAudio,
        version,
      ]),
    )
  }
  await checkSources({ ...project, assets }, true, signal)
  // Every part reopens its inputs. A replacement between renders must
  // never publish another file's frames under an earlier cache key.
  const verify = async (ids: Set<string>) => {
    for (const id of ids) {
      signal.throwIfAborted()
      const source = versions.get(id)!
      if ((await sourceVersion(source.path).catch(() => null)) !== source.version)
        throw Error('合成期间素材发生变化，请重新关联原片')
    }
  }
  // Only local rendering inputs belong to a part. Editing a subtitle near
  // the end should not invalidate the opening, even across project saves.
  const parts = plan.parts.map(({ timeline, window, frames: count }, i) => {
    const hash = base.copy().update(
      JSON.stringify({
        window,
        ...timeline,
        sourceDuration: undefined,
        clips: timeline.clips.map(({ sourceStart, sourceEnd, opIds, ...clip }) => clip),
      }),
    )
    for (const id of ids[i]) hash.update(sources.get(id)!)
    const bitmap = (id: string) => hash.update(JSON.stringify(id)).update(frames[id] ?? '')
    for (const cue of timeline.captions) {
      bitmap(cue.id)
      if (cue.emphasis) for (let n = 0; n < 9; n++) bitmap(cue.id + '@' + n)
    }
    for (const cue of graphicCues(timeline)) bitmap(cue.id)
    const key = hash.digest('hex')
    return { timeline, window, count, key, path: join(dir, key + '.mp4'), sources: ids[i] }
  })
  await mkdir(dir, { recursive: true })
  for (const { key } of parts) base.update(key)
  const path = join(dir, base.update('final').digest('hex') + '.mp4')
  const total = plan.toFrame - plan.fromFrame
  const fps = editFps(project.fps)
  const samples = Math.round((plan.toFrame * 48000) / fps) - Math.round((plan.fromFrame * 48000) / fps)
  const stats: ProofStats = {
    start: plan.fromFrame / fps,
    end: plan.toFrame / fps,
    parts: parts.length,
    reused: 0,
    hit: false,
    continuous: plan.continuous,
  }
  if (await cached(path, size, total, false, signal, fps, samples)) {
    await verify(used)
    progress(1)
    report?.({ ...stats, reused: parts.length, hit: true })
    return path
  }
  const multi = parts.length > 1
  let finished = 0
  for (const part of parts) {
    signal.throwIfAborted()
    if (fps === 30 && (await cached(part.path, size, part.count, true, signal, fps, part.count * 1600))) {
      stats.reused++
    } else {
      await render(
        project,
        part.timeline,
        multi ? part.path : path,
        size,
        frames,
        (v) => progress(((finished + v * part.count) / total) * (multi ? 0.95 : 1)),
        signal,
        {
          ...template,
          background: !!warming,
          preview: {
            scale,
            window: part.window,
            intermediate: multi,
            beforePublish: () => verify(part.sources),
          },
        },
      )
    }
    finished += part.count
    if (multi) progress((finished / total) * 0.95)
  }
  if (multi || stats.reused) {
    await verify(used)
    await joinProofs(
      parts.map((part) => part.path),
      path,
      total,
      signal,
    )
    await verify(used)
    progress(1)
  }
  signal.throwIfAborted()
  await pruneProofs(dir, path, warming?.visible).catch(() => {})
  report?.(stats)
  return path
}
