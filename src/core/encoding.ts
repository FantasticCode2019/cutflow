/** fps is the user-facing label. NTSC labels map to exact fractional rates. */
export type Encoding = {
  fps: number
  codec: 'h264' | 'hevc'
  quality: 'high' | 'standard' | 'compact'
  /** Target video bitrate in decimal Mbps. Omitted for constant quality. */
  bitrate?: number
  /** Prefer the Apple media engine for final export when available. */
  macHardware?: boolean
}

export const defaultEncoding: Readonly<Encoding> = Object.freeze({ fps: 30, codec: 'h264', quality: 'high' })
const ntsc = new Map([
  [23.976, 24000],
  [29.97, 30000],
  [59.94, 60000],
])

export function isFrameRate(fps: number) {
  return (Number.isInteger(fps) && fps >= 24 && fps <= 60) || ntsc.has(fps)
}

// IPC callers can supply arbitrary values. Only normalized scalar fields
// may reach the encoder, the queue and the output frame clock.
export function validateEncoding(value: Encoding = defaultEncoding): Encoding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('无效的编码设置')
  const { fps, codec, quality, bitrate, macHardware } = value
  if (!isFrameRate(fps)) throw Error('请输入 24 至 60 的整数帧率，或选择 23.976、29.97、59.94')
  if (codec !== 'h264' && codec !== 'hevc') throw Error('无效的视频编码')
  if (quality !== 'high' && quality !== 'standard' && quality !== 'compact') throw Error('无效的画质设置')
  if (macHardware !== undefined && typeof macHardware !== 'boolean') throw Error('无效的硬件编码设置')
  const settings = { fps, codec, quality, ...(macHardware ? { macHardware } : {}) }
  if (bitrate === undefined) return settings
  if (!Number.isFinite(bitrate) || bitrate < 1 || bitrate > 200 || !Number.isInteger(bitrate * 10))
    throw Error('目标视频码率为 1 至 200 Mbps，最多一位小数')
  return { ...settings, bitrate }
}

// An omitted encoding follows the project. Reject malformed explicit settings
// even when the caller supplies a valid project frame rate.
export function projectEncoding(project: { fps?: number }, encoding?: Encoding) {
  return validateEncoding(
    encoding === undefined ? { ...defaultEncoding, fps: project.fps ?? defaultEncoding.fps } : encoding,
  )
}

export function frameClock(label: number) {
  if (!isFrameRate(label)) throw Error('无效的帧率')
  const num = ntsc.get(label) ?? label
  const den = ntsc.has(label) ? 1001 : 1
  const fps = num / den
  // FFmpeg's microsecond AVTB rounds some samples over the next frame
  // boundary. Use an integer number of source ticks per output frame.
  const hz = num * (den === 1 ? 1_000_000 : 1_000)
  return {
    fps,
    rate: den === 1 ? String(num) : num + '/' + den,
    timeBase: den + '/' + num,
    hz,
    ticks: (seconds: number) => Math.round(seconds * hz),
    frame: (seconds: number) => Math.round(seconds * fps),
    first: (seconds: number) => Math.ceil(seconds * fps - 1e-7),
  }
}
export type FrameClock = ReturnType<typeof frameClock>
