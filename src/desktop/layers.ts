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

export function layerPlacement(layer: VideoLayer, start: number, mediaOffset: number) {
  function axis(name: 'x' | 'y') {
    const keys = layer.keys
    if (!keys?.length) return String(layer[name])
    // Each segment contributes zero before its first key and its full delta
    // after the second. This also holds the first/last pose outside the keys.
    const terms = [String(keys[0][name])]
    for (let i = 1; i < keys.length; i++) {
      const a = keys[i - 1]
      const b = keys[i]
      const delta = b[name] - a[name]
      if (!delta) continue
      const elapsed = `(t-${start}+${mediaOffset}-${a.time})`
      terms.push(`(${delta})*clip(${elapsed}/${b.time - a.time},0,1)`)
    }
    return terms.join('+')
  }
  // 4:4:4 allows odd pixel coordinates. In 4:2:0 FFmpeg snaps positions
  // down to multiples of two, which can visibly shift a small layer.
  return `overlay=x='round(W*(${axis('x')})/100-w/2)':y='round(H*(${axis('y')})/100-h/2)':format=yuv444:alpha=straight`
}
