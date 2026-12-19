import type { Encoding, FrameClock } from '../core/encoding'

export type Encoder = 'software' | 'videotoolbox'

// FFmpeg can list these encoders even when the underlying hardware is
// unavailable. Disallow the implicit software path so the retry uses the
// same libx264/libx265 presets as an explicit software export.
export function appleVideoArgs({ codec, quality, bitrate }: Encoding, clock: FrameClock) {
  const q = { high: 75, standard: 60, compact: 45 }
  return [
    '-c:v',
    codec + '_videotoolbox',
    '-allow_sw',
    '0',
    ...(codec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
    ...(bitrate === undefined ? ['-q:v', String(q[quality])] : ['-b:v', Math.round(bitrate * 1000) + 'k']),
    '-g',
    String(Math.round(clock.fps * 2)),
    '-pix_fmt',
    'yuv420p',
    '-r',
    clock.rate,
  ]
}

export class InvalidMovie extends Error {}

export async function encodeMovie(
  preferHardware: boolean,
  signal: AbortSignal,
  attempt: (encoder: Encoder, signal: AbortSignal, frame: (count: number) => void) => Promise<void>,
  idleMs = 30_000,
) {
  signal.throwIfAborted()
  if (preferHardware) {
    // A driver may stop returning frames without reporting an error. Kill
    // only this FFmpeg child, then wait for its close before retrying.
    const idle = new AbortController()
    const timer = setTimeout(() => idle.abort(Error('VideoToolbox 编码无响应')), idleMs)
    let frames = 0
    const frame = (count: number) => {
      if (count > frames) {
        frames = count
        timer.refresh()
      }
    }
    try {
      await attempt('videotoolbox', AbortSignal.any([signal, idle.signal]), frame)
      signal.throwIfAborted()
      idle.signal.throwIfAborted()
      return 'videotoolbox' as const
    } catch (error) {
      signal.throwIfAborted()
      // Don't repeat unrelated failures (media, filters or filesystem).
      if (
        !(error instanceof InvalidMovie) &&
        !(
          error instanceof Error &&
          /videotoolbox|VTCompressionSession|cannot create compression session|error while opening encoder|error submitting video frame to the encoder/i.test(
            error.message,
          )
        )
      )
        throw error
    } finally {
      clearTimeout(timer)
    }
  }
  signal.throwIfAborted()
  await attempt('software', signal, () => {})
  signal.throwIfAborted()
  return 'software' as const
}
