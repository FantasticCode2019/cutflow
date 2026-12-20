import { createHash } from 'node:crypto'
import { mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { definition } from '../core/effects'
import { graphicCues } from '../core/graphics'
import { segmentPlan } from '../core/segmentPlan'
import { validSegmentSeconds, type SegmentProgress } from '../core/segments'
import type { Asset, Project, Timeline } from '../core/types'
import type { Encoder } from './macEncoding'
import { resolveOutput, type RenderOptions } from './media/output'
import { render, protectSources } from './media/render'
import { movieSources, renderInputs } from './media/renderInputs'
import { run } from './media/runtime'
import { checkSources } from './projectMedia'
import { openSegmentCache } from './segmentCache'
import { IncompatibleSegments, joinSegments } from './segmentMux'

export type ResumeSettings = {
  seconds: number
  directory: string
  report?: (progress: SegmentProgress) => void | Promise<void>
}

async function version(path: string) {
  const file = await stat(path, { bigint: true })
  if (!file.isFile()) throw Error('导出素材不是普通文件')
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':')
}

async function sourceKeys(project: Project, assets: Asset[], signal: AbortSignal) {
  const versions = new Map<string, string>()
  const keys = new Map<string, string>()
  for (const a of assets) {
    signal.throwIfAborted()
    const stamp = await version(a.path)
    versions.set(a.path, stamp)
    keys.set(
      a.id,
      createHash('sha256')
        .update(
          JSON.stringify([
            a.path,
            stamp,
            a.fingerprint,
            a.width,
            a.height,
            a.duration,
            a.fps,
            a.kind,
            a.hasAudio,
            a.still,
            a.gif,
          ]),
        )
        .digest('hex'),
    )
  }
  await checkSources({ ...project, assets }, true, signal)
  return {
    // A reopened project has new session IDs. Identify each input by its
    // file version and decode parameters rather than the editor's handles.
    replace: (name: string, value: unknown) => {
      if (name !== 'assetId') return value
      if (value === undefined) return
      const key = keys.get(String(value))
      if (!key) throw Error('分段使用了未核验的素材')
      return key
    },
    verify: async (paths: Iterable<string> = versions.keys()) => {
      for (const path of paths) {
        const stamp = versions.get(path)
        signal.throwIfAborted()
        if (stamp !== (await version(path))) throw Error('分段渲染期间素材发生变化，请重新关联原片')
      }
    },
  }
}

// Keep the continuous mixer independent of video cuts, caption bitmaps and
// color changes. An edit to the bed need not re-encode a single video frame.
function soundInputs(t: Timeline) {
  return {
    duration: t.duration,
    clips: t.clips.map(({ assetId, start, end, sourceStart, sourceEnd, in: from, out, speed, volume }) => ({
      assetId,
      start,
      end,
      sourceStart,
      sourceEnd,
      from,
      out,
      speed,
      volume,
    })),
    music: t.music,
    mixer: t.mixer,
    transitions: t.transitions,
    effects: (t.effects ?? []).filter((o) => definition(o.effect).group === '音频'),
  }
}

export async function renderDelivery(
  project: Project,
  timeline: Timeline,
  destination: string,
  size: { width: number; height: number },
  captions: Record<string, string>,
  onProgress: (v: number) => void,
  signal: AbortSignal,
  options: RenderOptions,
  resume?: ResumeSettings,
): Promise<Encoder> {
  if (!resume) return render(project, timeline, destination, size, captions, onProgress, signal, options)
  if (!validSegmentSeconds(resume.seconds)) throw Error('分段时长需为 10 至 600 的整数秒')
  signal.throwIfAborted()
  const output = resolveOutput(timeline, size, options)
  const { encoding, expectedFrames } = output
  const state: SegmentProgress = { stage: 'video', total: 0, completed: 0, reused: 0, audioReused: false }
  async function notify(stage: SegmentProgress['stage']) {
    signal.throwIfAborted()
    state.stage = stage
    await resume?.report?.({ ...state })
    signal.throwIfAborted()
  }
  async function continuous(reason: string) {
    state.reason = reason
    await notify('continuous')
    return render(project, timeline, destination, size, captions, onProgress, signal, options)
  }
  if (options.wave) return continuous('波形画面需要连续音轨')
  if (project.assets.some((a) => a.offline)) return continuous('离线工程按原选区处理')
  const { parts, reason } = segmentPlan(timeline, encoding.fps, options.selection, resume.seconds)
  if (parts.length < 2) return continuous(reason ?? '未找到安全分段点')
  state.total = parts.length
  if (parts.reduce((n, p) => n + p.frames, 0) !== expectedFrames) throw Error('分段总帧数与导出范围不匹配')
  const assets = movieSources(project.assets, timeline, encoding.fps, options.selection)
  await protectSources(project.assets, destination)
  if (
    [destination, ...project.assets.map((a) => a.path)].some(
      (path) => dirname(resolve(path)).toLowerCase() === resolve(resume.directory).toLowerCase(),
    )
  )
    throw Error('请将原片和成片放在分段缓存目录之外')
  const sources = await sourceKeys(project, assets, signal)
  const paths = new Map(assets.map((a) => [a.id, a.path]))
  const cache = await openSegmentCache(resume.directory, signal)
  const runtime = await run('ffmpeg', ['-version'], { signal })
  const base = createHash('sha256').update('cutflow-delivery-v1').update(runtime)
  const transition = !!timeline.transitions?.length
  const video = base
    .copy()
    .update(JSON.stringify({ size, encoding, crop: options.crop, ratio: project.ratio, transition }))
  const files: string[] = []
  let encoder: Encoder | undefined
  let done = 0
  await notify('video')
  for (const { timeline: t, window, frames } of parts) {
    signal.throwIfAborted()
    // The compiled clip boundaries and explicit encoding already fix the
    // output rate, including when a 30 fps project has no stored fps field.
    const hash = video.copy().update(
      JSON.stringify(
        {
          window,
          ...t,
          sourceDuration: undefined,
          fps: undefined,
          clips: t.clips.map(({ opIds, sourceStart, sourceEnd, ...clip }) => clip),
        },
        sources.replace,
      ),
    )
    const bitmap = (id: string) => hash.update(JSON.stringify(id)).update(captions[id] ?? '')
    for (const cue of t.captions) {
      bitmap(cue.id)
      if (cue.emphasis) for (let i = 0; i < 9; i++) bitmap(cue.id + '@' + i)
    }
    for (const cue of graphicCues(t)) bitmap(cue.id)
    const part = await cache.obtain(hash.digest('hex'), 'mp4', async (temp) => {
      const engine = await render(
        project,
        t,
        temp,
        size,
        captions,
        (v) => onProgress((0.87 * (done + v * frames)) / expectedFrames),
        signal,
        {
          background: options.background,
          crop: options.crop,
          encoding,
          track: 'video',
          window,
          matchTransitionFormat: transition,
        },
      )
      const ids = renderInputs(project.assets, t, output.clock, window).ids
      await sources.verify(Array.from(ids, (id) => paths.get(id)!))
      return engine
    })
    if (encoder && encoder !== part.encoder) return continuous('分段编码器发生切换，统一重新编码')
    encoder = part.encoder
    files.push(part.path)
    done += frames
    state.completed++
    if (part.reused) state.reused++
    await notify('video')
    onProgress((0.87 * done) / expectedFrames)
  }
  await notify('audio')
  const audioKey = base
    .copy()
    .update(
      JSON.stringify(
        {
          audio: soundInputs(renderInputs(project.assets, timeline, output.clock, output.window).timeline),
          fps: encoding.fps,
          selection: options.selection,
          lufs: options.lufs,
        },
        sources.replace,
      ),
    )
    .digest('hex')
  const audio = await cache.obtain(audioKey, 'm4a', async (temp) => {
    const engine = await render(
      project,
      timeline,
      temp,
      size,
      {},
      (v) => onProgress(0.87 + v * 0.09),
      signal,
      { ...options, track: 'audio' },
    )
    await sources.verify()
    return engine
  })
  state.audioReused = audio.reused
  await notify('join')
  await sources.verify()
  await cache.verify()
  const stage = await mkdtemp(join(dirname(resolve(destination)), '.cutflow-join-'))
  try {
    const temp = join(stage, 'output.mp4')
    try {
      await joinSegments(files, audio.path, temp, output, signal, (v) => onProgress(0.96 + v * 0.03))
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof IncompatibleSegments) return await continuous('编码参数不兼容，统一重新编码')
      throw error
    }
    await cache.verify()
    await sources.verify()
    await protectSources(project.assets, destination)
    signal.throwIfAborted()
    await rename(temp, destination)
    onProgress(1)
    return encoder!
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}
