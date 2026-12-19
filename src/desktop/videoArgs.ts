import type { Encoding, FrameClock } from '../core/encoding'

const crf = {
  h264: { high: 18, standard: 23, compact: 28 },
  hevc: { high: 22, standard: 27, compact: 32 },
}

// The renderer has already validated the settings and selected the default
// H.264 clock for proofs. Choose exactly one rate-control mode per stream.
export function videoArgs({ codec, quality, bitrate }: Encoding, clock: FrameClock, preview: boolean) {
  const hevc = codec === 'hevc'
  const encoder = hevc
    ? ['libx265', '-tag:v', 'hvc1', '-x265-params', 'pools=2:frame-threads=2:log-level=error']
    : ['libx264', '-threads:v', '4']
  const control =
    bitrate === undefined
      ? ['-crf', String(preview ? 25 : crf[codec][quality])]
      : ['-b:v', Math.round(bitrate * 1000) + 'k']
  return [
    '-c:v',
    ...encoder,
    ...control,
    '-preset',
    preview || hevc ? 'veryfast' : 'fast',
    '-g',
    preview ? '15' : String(Math.round(clock.fps * 2)),
    '-pix_fmt',
    'yuv420p',
    '-r',
    clock.rate,
  ]
}
