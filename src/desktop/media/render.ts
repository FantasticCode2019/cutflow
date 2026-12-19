import { mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Asset, Project, Timeline } from '../../core/types'
import { recordingsByClip } from '../../core/detach'
import { validateLayer } from '../../core/layers'
import { layerPlacement, layerTransform } from '../layers'
import { joinClips } from '../transitions'
import type { Encoder } from '../macEncoding'
import { overlaySource } from '../overlaySource'
import { composeEffects } from '../effects'
import { graphicTrack } from '../graphics'
import { holdStill } from '../stills'
import { input, run } from './runtime'
import { even, HZ, opaqueStill, seconds, stereo } from './format'
import { captionTrack } from './captions'
import { resolveOutput, type RenderOptions } from './output'
import { encodeComposition } from './encode'

function fit(asset: Asset, width: number, height: number, zoom = 1, crop = false) {
  // Crop very wide or tall photos before scaling. Otherwise a long screenshot
  // filling a vertical delivery template could allocate an enormous intermediate.
  if (asset.still && crop) {
    const w = Math.min(asset.width, Math.max(1, Math.round((asset.height * width) / height)))
    const h = Math.min(asset.height, Math.max(1, Math.round((asset.width * height) / width)))
    return `crop=${w}:${h}:exact=1,scale=${even(width * zoom)}:${even(height * zoom)},setsar=1,crop=${width}:${height},${opaqueStill}`
  }
  const scale = (crop ? Math.max : Math.min)(width / asset.width, height / asset.height) * zoom
  const w = even(asset.width * scale)
  const h = even(asset.height * scale)
  return (
    `scale=${w}:${h},setsar=1,crop=${Math.min(width, w)}:${Math.min(height, h)},` +
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,${asset.still ? opaqueStill : 'format=yuv420p'}`
  )
}

function motion(multiplier: number, duration: number, offset: number, fps: number) {
  if (multiplier === 1) return ''
  // Move all four corners out by equal amounts. Subpixel interpolation avoids
  // the whole-pixel jumps of a slowly changing crop. 'in' is one-based here.
  const amount = `(in-1+${offset})*${(multiplier - 1) / (2 * fps * duration)}`
  const x = `W*${amount}`
  const y = `H*${amount}`
  return (
    ',perspective=sense=destination:eval=frame' +
    `:x0=-${x}:y0=-${y}:x1=W+${x}:y1=-${y}` +
    `:x2=-${x}:y2=H+${y}:x3=W+${x}:y3=H+${y}`
  )
}

function tempo(speed: number) {
  // Avoid atempo's sample skipping above 2x and its lower limit of 0.5x.
  if (speed === 1) return ''
  if (speed < 0.5) return `,atempo=0.5,atempo=${speed * 2}`
  if (speed > 2) return `,atempo=2,atempo=${speed / 2}`
  return `,atempo=${speed}`
}

function check(value: number, min: number, max: number) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error('时间线参数异常，请检查剪辑指令')
}

async function protectSources(assets: Asset[], destination: string) {
  const output = await stat(destination).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
  })
  if (!output) return
  for (const asset of assets) {
    const source = await stat(asset.path)
    if (output.dev === source.dev && output.ino === source.ino)
      throw new Error('导出路径与原始素材相同，请选择其他位置')
  }
}

// Skip long unused introductions on indexed movie inputs. A seek into a
// variable-rate gap can land on a keyframe whose DTS precedes the cut but
// whose picture belongs *after* it. Keep full decoding in ambiguous cases.
async function seekStart(asset: Asset, from: number, signal: AbortSignal) {
  if (from < 30 || !/\.(mp4|m4v|mov)$/i.test(asset.path)) return 0
  const start = Math.floor(from) - 2
  try {
    const result = await run(
      'ffprobe',
      [
        '-select_streams',
        'V:0',
        '-read_intervals',
        start + '%+#1',
        '-show_entries',
        'packet=pts_time,flags:format=start_time,format_name',
        '-of',
        'json',
        ...input(asset.path),
      ],
      { signal },
    )
    const { packets, format } = JSON.parse(result.toString())
    const first = packets?.[0]
    if (
      format?.format_name?.startsWith('mov,') &&
      Number(format.start_time) === 0 &&
      first?.flags?.startsWith('K') &&
      !first.flags.includes('D') &&
      Number(first.pts_time) > 0 &&
      Number(first.pts_time) <= start
    )
      return start
  } catch {
    signal.throwIfAborted()
  }
  return 0
}

export async function render(
  project: Project,
  timeline: Timeline,
  destination: string,
  size: { width: number; height: number },
  captions: Record<string, string>,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
  options: RenderOptions = {},
): Promise<Encoder> {
  signal.throwIfAborted()
  const output = resolveOutput(timeline, size, options)
  const { width, height, clock, window } = output
  const { fps: FPS, hz: VIDEO_HZ, ticks: videoTicks, first: frameAtOrAfter, rate, timeBase } = clock
  await protectSources(project.assets, destination)
  const assets = new Map(project.assets.map((a) => [a.id, a]))
  const inputs: string[] = []
  const graph: string[] = []
  const video: string[] = []
  const audio: string[] = []
  let index = -1
  const addInput = (path: string, loop = false) => {
    if (loop) inputs.push('-stream_loop', '-1')
    inputs.push('-threads', '2', ...input(path, rate))
    return ++index
  }
  const span = (start: number, end: number) => {
    check(start, 0, timeline.duration)
    check(end, start, timeline.duration + 1e-6)
  }

  // Detached source audio belongs to the shot. Use a single non-looping
  // decoder per recording, even after a reorder or many short silence cuts.
  const recordings = recordingsByClip(timeline)
  const recordingInputs = new Map<string, number>()
  for (const track of timeline.music) {
    if (!track.detached) continue
    const asset = assets.get(track.assetId)
    if (!asset?.hasAudio) throw new Error('分离音频缺少音轨')
    span(track.start, track.end)
    check(track.speed ?? 1, 0.25, 4)
    check(track.volume, 0, 1)
    check(track.mediaOffset ?? 0, 0, asset.duration)
    const path = resolve(asset.path)
    if (!recordingInputs.has(path)) recordingInputs.set(path, addInput(path))
  }
  const sourceAudio = (slot: number, from: number, to: number, speed: number, volume: number) =>
    `[${slot}:a:0]atrim=start=${seconds(from)}:end=${seconds(to)},asetpts=PTS-${seconds(from)}/TB,` +
    `aresample=${HZ}:first_pts=0,${stereo}${tempo(speed)},volume=${volume},apad`

  for (const [i, clip] of timeline.clips.entries()) {
    const asset = assets.get(clip.assetId)
    if (asset?.kind !== 'video') throw new Error('未找到视频素材')
    span(clip.start, clip.end)
    check(clip.in, 0, asset.duration)
    check(clip.out, clip.in, asset.duration + 1e-6)
    check(clip.speed, 0.25, 4)
    check(clip.volume, 0, 1)
    check(clip.zoom, 1, 3)
    check(clip.motion ?? 1, 1, 1.5)
    const previous = timeline.clips[i - 1]
    // One decoder for adjacent edits of the same source, including silence cuts.
    if (!previous || previous.assetId !== clip.assetId || clip.in < previous.out - 1e-6) {
      const seek = await seekStart(asset, clip.in, signal)
      // Keep the preceding GOP and restore the original video/audio timebase
      // for every clip sharing this decoder, including off-grid split points.
      if (seek) inputs.push('-ss', String(seek), '-noaccurate_seek', '-itsoffset', String(seek))
      addInput(asset.path)
    }
    // Round absolute boundaries on each stream's grid, not individual clip lengths.
    const frames = clock.frame(clip.end) - clock.frame(clip.start)
    const samples = Math.round(clip.end * HZ) - Math.round(clip.start * HZ)
    if (frames > 0) {
      const transform = fit(asset, width, height, clip.zoom, options.crop)
      // Let fps discard negative timestamps while keeping the last frame
      // before the cut. A VFR screen recording may hold that frame for
      // several seconds, even if its average frame rate is high.
      const source = asset.still
        ? holdStill(transform, frames, timeBase)
        : `settb=1/${VIDEO_HZ},trim=end_pts=${videoTicks(clip.out)},setpts=(PTS-${videoTicks(clip.videoIn ?? clip.in)})/${clip.speed},` +
          `tpad=stop_mode=clone:stop=-1,fps=${rate}:start_time=0:round=up,trim=end_frame=${frames},${transform}`
      graph.push(
        `[${index}:V:0]${source}` +
          motion(
            clip.motion ?? 1,
            clip.motionRange ? clip.motionRange.end - clip.motionRange.start : clip.end - clip.start,
            clock.frame(clip.start) - clock.frame(clip.motionRange?.start ?? clip.start),
            FPS,
          ) +
          `[v${i}]`,
      )
      video.push(`[v${i}]`)
    }
    if (samples > 0) {
      const tracks: string[] = []
      if (asset.hasAudio && clip.volume > 0)
        tracks.push(sourceAudio(index, clip.in, clip.out, clip.speed, clip.volume))
      for (const take of recordings.get(i) ?? []) {
        const count = Math.round(take.end * HZ) - Math.round(take.start * HZ)
        if (count <= 0 || take.volume === 0) continue
        const delay = Math.round(take.start * HZ) - Math.round(clip.start * HZ)
        const slot = recordingInputs.get(resolve(assets.get(take.assetId)!.path))!
        const offset = take.mediaOffset ?? 0
        const speed = take.speed ?? 1
        // Trim before atempo. Padding a short source must never fetch samples
        // from the following deletion or loop the beginning of the recording.
        const source = sourceAudio(slot, offset, offset + (take.end - take.start) * speed, speed, take.volume)
        tracks.push(
          count === samples ? source : `${source},atrim=end_sample=${count},adelay=${delay}S:all=1,apad`,
        )
      }
      if (!tracks.length) tracks.push(`anullsrc=r=${HZ}:cl=stereo,${stereo}`)
      const labels = tracks.map((track, j) => {
        const label = tracks.length === 1 ? `[a${i}]` : `[a${i}_${j}]`
        graph.push(`${track},atrim=end_sample=${samples},asetpts=N/SR/TB${label}`)
        return label
      })
      if (labels.length > 1) graph.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0[a${i}]`)
      audio.push(`[a${i}]`)
    }
  }
  if (!video.length || !audio.length) throw new Error('片段不足一帧，请增加视频长度')
  joinClips(graph, video, audio, timeline, clock)

  // The main sequence remains the clock and the only source of original
  // audio. Later overlays take priority until their half-open interval ends.
  let picture = '[picture]'
  for (const overlay of timeline.overlays ?? []) {
    const asset = assets.get(overlay.assetId)
    if (asset?.kind !== 'video') throw new Error('未找到补充画面素材')
    span(overlay.start, overlay.end)
    const duration = overlay.end - overlay.start
    check(duration, 0, asset.duration - (overlay.mediaOffset ?? 0) + 1e-6)
    const first = frameAtOrAfter(overlay.start)
    const after = frameAtOrAfter(overlay.end)
    if (after <= first) continue
    const { layer, mediaOffset = 0 } = overlay
    check(mediaOffset, 0, asset.duration)
    if (layer) {
      validateLayer(layer, asset.duration)
      if (layer.keys ? layer.keys.every((k) => !(k.opacity ?? layer.opacity)) : !layer.opacity) continue
    }
    const slot = addInput(asset.path)
    const sourceStart = mediaOffset + first / FPS - overlay.start
    const { transform, animation } = layer
      ? layerTransform(asset, size, layer, sourceStart, slot, FPS)
      : { transform: fit(asset, width, height), animation: '' }
    const source = overlaySource(clock, asset, sourceStart, after - first, transform)
    const enable = `enable='between(n,${first},${after - 1})'`
    const placement = layer ? layerPlacement(layer, overlay.start, mediaOffset) + ':' : 'overlay='
    // Match exact output ticks on both inputs, including clips starting between frames.
    graph.push(`${picture}settb=${timeBase},setpts=N[clock${slot}]`)
    graph.push(`[${slot}:V:0]${source}${animation},settb=${timeBase},setpts=N+${first}[b${slot}]`)
    graph.push(`[clock${slot}][b${slot}]${placement}${enable}[layer${slot}]`)
    picture = `[layer${slot}]`
  }

  for (const [i, fade] of (timeline.fades ?? []).entries()) {
    span(fade.start, fade.end)
    const half = (fade.end - fade.start) / 2
    if (half < 1e-6) continue
    const mid = fade.start + half
    const first = frameAtOrAfter(fade.start)
    const center = frameAtOrAfter(mid)
    const after = frameAtOrAfter(fade.end)
    graph.push(
      `${picture}fade=t=out:st=${seconds(fade.start)}:d=${seconds(half)}:enable='between(n,${first},${center - 1})',` +
        `fade=t=in:st=${seconds(mid)}:d=${seconds(half)}:enable='between(n,${center},${after - 1})'[fade${i}]`,
    )
    picture = `[fade${i}]`
  }

  const mix: string[] = []
  for (const track of [...timeline.music].sort((a, b) => a.start - b.start)) {
    if (track.detached) continue
    const asset = assets.get(track.assetId)
    if (!asset?.hasAudio) throw new Error('背景音乐缺少音轨')
    span(track.start, track.end)
    check(track.volume, 0, 1)
    const slot = addInput(asset.path, true)
    graph.push(
      `[${slot}:a:0]atrim=start=${seconds(track.mediaOffset ?? 0)}:duration=${seconds(track.end - track.start)},asetpts=PTS-STARTPTS,${stereo},` +
        `volume=${track.volume},adelay=${Math.round(track.start * HZ)}S:all=1[m${slot}]`,
    )
    mix.push(`[m${slot}]`)
  }

  // Keep the staging file on the same volume as the destination. A cancelled
  // or failed export must never replace a previous successful export.
  const staging = await mkdtemp(join(dirname(resolve(destination)), '.cutflow-'))
  try {
    const layers = await composeEffects(
      timeline,
      assets,
      graph,
      addInput,
      picture,
      mix,
      width,
      height,
      staging,
      signal,
      clock,
      options,
    )
    picture = layers.picture
    if (timeline.captions.length) {
      for (const cue of timeline.captions) span(cue.start, cue.end)
      const path = await captionTrack(timeline.captions, captions, staging, width, height, signal, clock)
      // FFconcat needs this flag for per-image framerate. Its manifest contains
      // only internally generated numeric file names, never user-provided paths.
      inputs.push('-f', 'concat', '-safe', '0')
      const slot = addInput(path)
      // Frame sync must compare equal ticks. The concatenated video uses
      // microseconds, where 2/30 s can be truncated a microsecond before the
      // matching caption, dropping one pose and repeating the previous one.
      graph.push(`${picture}settb=${timeBase},setpts=N[captionClock]`)
      graph.push(`[captionClock][${slot}:v:0]overlay[subtitled]`)
      picture = '[subtitled]'
    }

    const graphics = await graphicTrack(timeline, captions, staging, width, height, signal, (...args) =>
      captionTrack(...args, clock),
    )
    if (graphics) {
      inputs.push('-f', 'concat', '-safe', '0')
      const slot = addInput(graphics)
      graph.push(`${picture}settb=${timeBase},setpts=N[graphicClock]`)
      graph.push(`[graphicClock][${slot}:v:0]overlay[drawn]`)
      picture = '[drawn]'
    }
    let sound = layers.sound
    if (window) {
      // Slice only the final composite. Transitions, animated captions, audio
      // filters and music must see the same history as a full project export.
      const { fromFrame, toFrame } = window
      const first = fromFrame * (HZ / FPS)
      const after = toFrame * (HZ / FPS)
      graph.push(
        `${picture}trim=start_frame=${fromFrame}:end_frame=${toFrame},settb=${timeBase},setpts=N[windowVideo]`,
        `${sound}${stereo},apad=whole_len=${after},atrim=start_sample=${first}:end_sample=${after},asetpts=N/SR/TB[windowAudio]`,
      )
      picture = '[windowVideo]'
      sound = '[windowAudio]'
    }
    const { encoder, path } = await encodeComposition(
      { staging, graph, inputs, picture, sound },
      output,
      onProgress,
      signal,
    )
    await options.preview?.beforePublish?.()
    signal.throwIfAborted()
    await rename(path, destination)
    onProgress(1)
    return encoder
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 })
  }
}
