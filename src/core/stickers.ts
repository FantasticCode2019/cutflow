import { ParameterError } from './parameters'
import type { Asset, VideoLayer } from './types'

export const maxGifBytes = 32 * 1024 * 1024

export function isStickerAsset(asset: Asset) {
  return asset.kind === 'video' && (asset.still === true || asset.gif === true)
}

// A sticker has an unbounded layer clock. Only the GIF image lookup wraps
// around a cycle. Its transform keys and split offsets keep advancing.
export function layerDuration(asset: Asset, layer?: VideoLayer): number {
  if (!layer?.sticker) return asset.duration
  if (!isStickerAsset(asset)) throw new ParameterError('layer.sticker', '贴纸仅支持静态图片和 GIF')
  return Number.POSITIVE_INFINITY
}

export const stickerIntros = ['弹入', '淡入', '上浮', '摇摆'] as const

// Use the same editable keys as a hand-built animation, including the
// source offset of a sticker that has already been split.
export function stickerIntro(
  layer: VideoLayer,
  offset: number,
  length: number,
  rate: number,
  style: (typeof stickerIntros)[number],
): VideoLayer {
  const { x, y, scale, opacity, rotation } = layer
  const frames = Math.min(Math.round(0.45 * rate), Math.floor(length * rate + 1e-7) - 1)
  if (frames < 3) throw Error('贴纸至少需要 4 帧才能添加入场动画')
  const mid = offset + Math.round(frames * 0.58) / rate
  const end = offset + frames / rate
  const start = { time: offset, x, y, easing: 'ease-out' as const }
  const finish = { time: end, x, y }
  const middle = { time: mid, x, y, easing: 'ease-in-out' as const }
  switch (style) {
    case '淡入':
      return {
        ...layer,
        keys: [
          { ...start, opacity: 0 },
          { ...finish, opacity },
        ],
      }
    case '上浮':
      return {
        ...layer,
        keys: [
          { ...start, y: Math.min(100, y + 18), opacity: 0 },
          { ...finish, opacity },
        ],
      }
    case '摇摆':
      return {
        ...layer,
        keys: [
          { ...start, rotation: Math.max(-180, rotation - 24) },
          { ...middle, rotation: Math.min(180, rotation + 14) },
          { ...finish, rotation },
        ],
      }
    case '弹入':
      return {
        ...layer,
        keys: [
          { ...start, scale: Math.max(5, scale * 0.25), opacity: 0 },
          { ...middle, scale: Math.min(200, scale * 1.15), opacity },
          { ...finish, scale },
        ],
      }
  }
}
