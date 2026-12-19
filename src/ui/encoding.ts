import { defaultEncoding, type Encoding } from '../core/encoding'

export const qualityLabels: Record<Encoding['quality'], string> = {
  high: '高画质',
  standard: '标准画质',
  compact: '较小文件',
}

export function encodingLabel({ fps, codec, quality, bitrate, macHardware }: Encoding = defaultEncoding) {
  const rate = bitrate === undefined ? qualityLabels[quality] : '目标 ' + bitrate + ' Mbps'
  return (
    [fps + ' fps', codec === 'hevc' ? 'HEVC' : 'H.264', rate].join(' · ') + (macHardware ? ' · 硬件优先' : '')
  )
}
