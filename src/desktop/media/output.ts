import { frameClock, projectEncoding, type Encoding } from '../../core/encoding'
import type { Timeline } from '../../core/types'
import { exportWindow } from '../../core/exportRange'
import { HZ, ratio, type Stream } from './format'

export type RenderOptions = {
  selection?: [number, number]
  encoding?: Encoding
  lufs?: number
  background?: boolean
  wave?: boolean
  crop?: boolean
  preview?: {
    scale: number
    window?: { fromFrame: number; toFrame: number }
    intermediate?: boolean
    beforePublish?: () => Promise<void>
  }
}

// Resolve the output clock once. Graph construction, both encoder attempts,
// and the final track check must agree on the same frame and sample range.
export function resolveOutput(
  timeline: Pick<Timeline, 'duration' | 'clips' | 'fps'>,
  size: { width: number; height: number },
  options: RenderOptions,
) {
  const { width, height } = size
  if (![width, height].every((dim) => Number.isInteger(dim) && dim >= 2 && dim <= 8192 && dim % 2 === 0)) {
    throw new Error('导出宽高需要为 2 到 8192 之间的偶数')
  }
  if (!timeline.clips.length || !Number.isFinite(timeline.duration) || timeline.duration <= 0)
    throw new Error('没有可导出的视频')
  const encoding = projectEncoding(timeline, options.preview ? undefined : options.encoding)
  if (encoding.codec === 'hevc' && Math.min(width, height) < 16)
    throw Error('HEVC 导出宽高至少为 16 像素，请切换画幅或使用 H.264')
  const clock = frameClock(encoding.fps)
  const intermediate = options.preview?.intermediate
  const totalFrames = clock.frame(timeline.duration)
  if (!totalFrames) throw Error('视频时长不足一帧，请延长片段或提高导出帧率')
  if (options.preview && options.selection !== undefined) throw Error('选区导出不能使用预览设置')
  const window =
    options.selection !== undefined
      ? exportWindow(timeline.duration, encoding.fps, options.selection)
      : (options.preview?.window ?? (intermediate ? { fromFrame: 0, toFrame: totalFrames } : undefined))
  if (
    window &&
    (!Number.isSafeInteger(window.fromFrame) ||
      !Number.isSafeInteger(window.toFrame) ||
      window.fromFrame < 0 ||
      window.toFrame <= window.fromFrame ||
      window.toFrame > totalFrames)
  )
    throw Error('预览帧范围无效')
  const duration = window ? (window.toFrame - window.fromFrame) / clock.fps : timeline.duration

  const audioWindow = window && {
    first: Math.round((window.fromFrame * HZ) / clock.fps),
    after: Math.round((window.toFrame * HZ) / clock.fps),
  }
  return {
    audioWindow,
    width,
    height,
    encoding,
    clock,
    window,
    duration,
    expectedFrames: window ? window.toFrame - window.fromFrame : totalFrames,
    intermediate: !!intermediate,
    preview: !!options.preview,
    background: options.background,
  }
}
export type Output = ReturnType<typeof resolveOutput>

export class InvalidMovie extends Error {}

export function verifyTracks(streams: Stream[], output: Output) {
  const { width, height, encoding, clock, expectedFrames, window, duration, intermediate } = output
  const expectedAudio = output.audioWindow
    ? (output.audioWindow.after - output.audioWindow.first) / HZ
    : duration
  const videoStream = streams.find((s) => s.codec_type === 'video')
  const audioStream = streams.find((s) => s.codec_type === 'audio')
  if (
    !videoStream ||
    !audioStream ||
    videoStream.codec_name !== encoding.codec ||
    videoStream.width !== width ||
    videoStream.height !== height ||
    Math.abs(ratio(videoStream.avg_frame_rate) - clock.fps) > 1e-6 ||
    Number(videoStream.nb_frames) !== expectedFrames ||
    audioStream.codec_name !== (intermediate ? 'alac' : 'aac') ||
    !(Math.abs(Number(audioStream.duration) - expectedAudio) <= (window ? 1e-6 : 0.1))
  )
    throw new InvalidMovie('导出文件校验失败，请检查编码、帧数与音视频轨道')
}
