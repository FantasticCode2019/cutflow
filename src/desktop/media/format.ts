import { HZ } from '../../core/mixer'

// Keep filters and track validation on the same units for proxies and exports.
export const seconds = (value: number) => value.toFixed(7)
export const even = (value: number) => Math.max(2, 2 * Math.round(value / 2))
// Opaque tracks and MP4 previews composite photos on black. Discarding alpha
// directly can reveal hidden RGB pixels. PiP instead keeps the original alpha.
export const opaqueStill = 'format=gbrap,premultiply=inplace=1,format=yuv420p'

export interface Stream {
  codec_type: string
  codec_name: string
  pix_fmt?: string
  width?: number
  height?: number
  sample_aspect_ratio?: string
  avg_frame_rate?: string
  r_frame_rate?: string
  duration?: string
  nb_frames?: string
  nb_read_frames?: string
  disposition?: { attached_pic?: number }
  side_data_list?: { rotation?: number }[]
  tags?: { rotate?: string }
}

export function ratio(value?: string) {
  const [a, b] = (value ?? '').split(/[:/]/).map(Number)
  return a > 0 && b > 0 ? a / b : 0
}

export { HZ }
export const stereo = `aformat=sample_fmts=fltp:sample_rates=${HZ}:channel_layouts=stereo`
