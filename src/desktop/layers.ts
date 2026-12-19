import { layerSize } from '../core/layers'
import type { Asset, VideoLayer } from '../core/types'

// Preserve straight alpha through the entire transform. Transparent pixels
// outside a rotated image must reveal lower tracks, not cover them with black.
export function layerTransform(asset: Asset, frame: { width: number; height: number }, layer: VideoLayer) {
  const { width, height } = layerSize(asset, frame, layer.scale)
  const filters = [`scale=${width}:${height}`, 'setsar=1', 'format=rgba']
  const angle = layer.rotation
  if (angle === 90) filters.push('transpose=clock')
  else if (angle === -90) filters.push('transpose=cclock')
  else if (Math.abs(angle) === 180) filters.push('hflip', 'vflip')
  else if (angle) {
    const radians = (angle * Math.PI) / 180
    const c = Math.abs(Math.cos(radians))
    const s = Math.abs(Math.sin(radians))
    const w = 2 * Math.ceil((width * c + height * s) / 2)
    const h = 2 * Math.ceil((height * c + width * s) / 2)
    filters.push(`rotate=${radians}:ow=${w}:oh=${h}:c=black@0`)
  }
  if (layer.opacity !== 100) filters.push(`colorchannelmixer=aa=${layer.opacity / 100}`)
  return filters.join(',')
}

export function layerPlacement(layer: VideoLayer) {
  // 4:4:4 allows odd pixel coordinates. In 4:2:0 FFmpeg snaps positions
  // down to multiples of two, which can visibly shift a small layer.
  return `overlay=x='round(W*${layer.x}/100-w/2)':y='round(H*${layer.y}/100-h/2)':format=yuv444:alpha=straight`
}
