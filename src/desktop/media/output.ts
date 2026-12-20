import { frameClock, projectEncoding, type Encoding } from '../../core/encoding'
import type { Timeline } from '../../core/types'
import { exportWindow } from '../../core/exportRange'
import { HZ, ratio, type Stream } from './format'

export type RenderOptions = {
  // Professional exchange renders the entire project on its own clock.
  handoff?: '422' | 'hq' | 'wav'
  /** Frame indices in a standalone picture track to split without encoding again. */
  keyframes?: number[]
  // Final-quality video pieces keep an exact frame window. The soundtrack
  // is mixed and encoded once on the original timeline, including its history.
  track?: 'video' | 'audio'
  window?: { fromFrame: number; toFrame: number }
  matchTransitionFormat?: boolean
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
  const { handoff } = options
  if (handoff && (options.preview || options.selection || options.track || options.encoding || options.wave))
    throw Error('交接母版和分轨须按工程设置导出全片')
  const encoding = projectEncoding(timeline, options.preview ? undefined : options.encoding)
  if (encoding.codec === 'hevc' && Math.min(width, height) < 16)
    throw Error('HEVC 导出宽高至少为 16 像素，请切换画幅或使用 H.264')
  const clock = frameClock(encoding.fps)
  const intermediate = options.preview?.intermediate
  const totalFrames = clock.frame(timeline.duration)
  if (!totalFrames) throw Error('视频时长不足一帧，请延长片段或提高导出帧率')
  if (options.preview && options.selection !== undefined) throw Error('选区导出不能使用预览设置')
  if (options.track && (options.preview || options.wave)) throw Error('合成预览和波形视频需要音画同步渲染')
  if (options.window && (options.track !== 'video' || options.selection !== undefined))
    throw Error('分段帧范围仅适用于独立视频轨道')
  const window =
    options.selection !== undefined
      ? exportWindow(timeline.duration, encoding.fps, options.selection)
      : (options.window ??
        options.preview?.window ??
        (intermediate ? { fromFrame: 0, toFrame: totalFrames } : undefined))
  if (
    window &&
    (!Number.isSafeInteger(window.fromFrame) ||
      !Number.isSafeInteger(window.toFrame) ||
      window.fromFrame < 0 ||
      window.toFrame <= window.fromFrame ||
      window.toFrame > totalFrames)
  )
    throw Error(options.track ? '分段帧范围无效' : '预览帧范围无效')
  const duration = window ? (window.toFrame - window.fromFrame) / clock.fps : timeline.duration
  const expectedFrames = window ? window.toFrame - window.fromFrame : totalFrames
  const keyframes = options.keyframes
  if (
    keyframes !== undefined &&
    (options.track !== 'video' ||
      encoding.macHardware ||
      !Array.isArray(keyframes) ||
      keyframes.some((n) => !Number.isSafeInteger(n) || n < 0 || n >= expectedFrames))
  )
    throw Error('分镜切点需要独立视频轨道、软件编码和有效帧号')

  const audioWindow = window && {
    first: Math.round((window.fromFrame * HZ) / clock.fps),
    after: Math.round((window.toFrame * HZ) / clock.fps),
  }
  return {
    ...(keyframes?.length ? { keyframes: [...new Set(keyframes)].sort((a, b) => a - b) } : {}),
    handoff,
    track: handoff === 'wav' ? ('audio' as const) : options.track,
    matchTransitionFormat: options.track === 'video' && !!options.matchTransitionFormat,
    audioWindow,
    width,
    height,
    encoding,
    clock,
    window,
    duration,
    expectedFrames,
    intermediate: !!intermediate,
    preview: !!options.preview,
    background: options.background,
  }
}
export type Output = ReturnType<typeof resolveOutput>

export class InvalidMovie extends Error {}

export type EncodedStream = Stream & {
  codec_tag_string?: string
  start_pts?: number
  duration_ts?: number
  time_base?: string
  has_b_frames?: number
  sample_rate?: string
  channels?: number
}

export function verifyTracks(streams: EncodedStream[], output: Output) {
  const { width, height, encoding, clock, expectedFrames, window, duration, intermediate, track, handoff } =
    output
  const expectedAudio = output.audioWindow
    ? (output.audioWindow.after - output.audioWindow.first) / HZ
    : duration
  const videoStream = streams.find((s) => s.codec_type === 'video')
  const audioStream = streams.find((s) => s.codec_type === 'audio')
  const validVideo =
    videoStream &&
    videoStream.codec_name === (handoff ? 'prores' : encoding.codec) &&
    videoStream.width === width &&
    videoStream.height === height &&
    Math.abs(ratio(videoStream.avg_frame_rate) - clock.fps) <= 1e-6 &&
    Number(videoStream.nb_frames) === expectedFrames
  if (handoff) {
    if (
      streams.length !== (handoff === 'wav' ? 1 : 2) ||
      audioStream?.codec_name !== 'pcm_s24le' ||
      audioStream.channels !== 2 ||
      Number(audioStream.sample_rate) !== HZ ||
      audioStream.time_base !== '1/' + HZ ||
      audioStream.duration_ts !== Math.round(duration * HZ)
    )
      throw new InvalidMovie('交接音频校验失败，请检查 PCM 编码、声道和采样点数')
    if (
      handoff !== 'wav' &&
      (!validVideo ||
        videoStream.start_pts !== 0 ||
        audioStream.start_pts !== 0 ||
        videoStream.pix_fmt !== 'yuv422p10le' ||
        videoStream.codec_tag_string !== (handoff === 'hq' ? 'apch' : 'apcn'))
    )
      throw new InvalidMovie('ProRes 母版校验失败，请检查编码档位、画幅及帧数')
    return
  }
  const validAudio =
    audioStream &&
    audioStream.codec_name === (intermediate ? 'alac' : 'aac') &&
    Math.abs(Number(audioStream.duration) - expectedAudio) <= (window ? 1e-6 : 0.1)
  if ((track !== 'audio' && !validVideo) || (track !== 'video' && !validAudio))
    throw new InvalidMovie('导出文件校验失败，请检查编码、帧数与音视频轨道')
  if (!track) return
  const [numerator, denominator = '1'] = clock.rate.split('/')
  const stream = streams[0]
  if (
    streams.length !== 1 ||
    stream.start_pts !== 0 ||
    (track === 'video'
      ? stream.has_b_frames !== 0 ||
        stream.time_base !== '1/' + numerator ||
        stream.duration_ts !== expectedFrames * Number(denominator)
      : Number(stream.sample_rate) !== HZ || stream.channels !== 2 || stream.time_base !== '1/' + HZ)
  )
    throw new InvalidMovie('导出轨道时间基、起点或分段格式无效')
}
