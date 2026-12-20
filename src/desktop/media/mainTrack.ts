import type { Asset, Project } from '../../core/types'
import { holdStill } from '../stills'
import { joinClips } from '../transitions'
import { checkRange, type RenderGraph } from './renderGraph'
import { prepareClipAudio } from './audioGraph'
import { fit } from './videoGraph'
import { portraitCrop } from './portraitCrop'
import { HZ } from './format'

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

// The caller supplies the verified seek point. Filter construction itself
// does not probe files, open decoders or write staging artifacts.
export async function appendMainTrack(
  plan: RenderGraph,
  seekStart: (asset: Asset, from: number) => Promise<number>,
  { crop, ratio }: { crop?: boolean; ratio?: Project['ratio'] } = {},
) {
  const { timeline, assets, graph, output, addInput, span } = plan
  const { width, height, clock, track } = output
  const { fps: FPS, hz: VIDEO_HZ, ticks: videoTicks, rate, timeBase } = clock
  const mixClip = track === 'video' ? undefined : prepareClipAudio(plan)
  const video: string[] = []
  const audio: string[] = []
  let sourceSlot = -1
  for (const [i, clip] of timeline.clips.entries()) {
    const asset = assets.get(clip.assetId)
    if (asset?.kind !== 'video') throw new Error('未找到视频素材')
    span(clip.start, clip.end)
    checkRange(clip.in, 0, asset.duration)
    checkRange(clip.out, clip.in, asset.duration + 1e-6)
    checkRange(clip.speed, 0.25, 4)
    checkRange(clip.volume, 0, 1)
    checkRange(clip.zoom, 1, 3)
    checkRange(clip.motion ?? 1, 1, 1.5)
    const previous = timeline.clips[i - 1]
    // One decoder for adjacent edits of the same source, including silence cuts.
    if (
      (track !== 'audio' || asset.hasAudio) &&
      (!previous || previous.assetId !== clip.assetId || clip.in < previous.out - 1e-6)
    ) {
      const seek = await seekStart(asset, clip.in)
      sourceSlot = addInput(asset.path, { seek })
    }
    // Round absolute boundaries on each stream's grid, not individual clip lengths.
    const frames = clock.frame(clip.end) - clock.frame(clip.start)
    if (track !== 'audio' && frames > 0) {
      const { fixed, animated } =
        ratio === '9:16' && clip.reframe
          ? portraitCrop(asset, clip, clip.reframe, output)
          : { fixed: fit(asset, width, height, clip.zoom, crop), animated: '' }
      // Let fps discard negative timestamps while keeping the last frame
      // before the cut. A VFR screen recording may hold that frame for
      // several seconds, even if its average frame rate is high.
      const source = asset.still
        ? holdStill(fixed, frames, timeBase)
        : `settb=1/${VIDEO_HZ},trim=end_pts=${videoTicks(clip.out)},setpts=(PTS-${videoTicks(clip.videoIn ?? clip.in)})/${clip.speed},` +
          `tpad=stop_mode=clone:stop=-1,fps=${rate}:start_time=0:round=up,trim=end_frame=${frames},${fixed}`
      graph.push(
        `[${sourceSlot}:V:0]${source}${animated}` +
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

    const audioLabel = mixClip?.(i, sourceSlot, asset.hasAudio)
    if (audioLabel) audio.push(audioLabel)
  }
  if ((track !== 'audio' && !video.length) || (track !== 'video' && !audio.length))
    throw new Error('片段不足一帧，请增加视频长度')
  // An offline prefix can end between common frame/sample boundaries. The
  // alignment lead is strictly before the output, never a replacement shot.
  const { start } = timeline.clips[0]
  if (start > 0) {
    const frames = clock.frame(start)
    const samples = Math.round(start * HZ)
    if (
      !output.window ||
      (video.length && frames > output.window.fromFrame) ||
      (audio.length && samples > output.audioWindow!.first)
    )
      throw Error('选区前缺少有效片段')
    if (frames && video.length) {
      graph.push(`${video[0]}tpad=start_mode=clone:start=${frames},setpts=PTS-STARTPTS[alignedVideo]`)
      video[0] = '[alignedVideo]'
    }
    if (samples && audio.length) {
      graph.push(`${audio[0]}adelay=${samples}S:all=1[alignedAudio]`)
      audio[0] = '[alignedAudio]'
    }
  }
  joinClips(graph, video, audio, timeline, clock, output.matchTransitionFormat)
  mixClip?.appendFloating()
}
