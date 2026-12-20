import { reframeRect, validateReframe, type Reframe } from '../../core/reframe'
import type { Asset, Clip } from '../../core/types'
import { even, opaqueStill } from './format'
import type { Output } from './output'
import { positionCurve } from './positionCurve'
import { checkRange } from './renderGraph'

export function portraitCrop(asset: Asset, clip: Clip, value: Reframe, { width, height, clock }: Output) {
  validateReframe(value)
  const origin = clip.videoIn ?? clip.in
  checkRange(origin, 0, asset.duration + 1e-6)
  const frames = clock.frame(clip.end) - clock.frame(clip.start)
  const step = clip.speed / clock.fps
  const box = reframeRect(asset, value)
  // Constrain the unzoomed portrait window first. Zoom and the existing
  // motion filter then push into the chosen center without moving it.
  function center(axis: 'x' | 'y', extent: number) {
    if (extent === 100) return '50'
    const position = value.keys ? positionCurve(value.keys, axis, origin, step, frames) : value[axis]
    return `clip(${position},${extent / 2},${100 - extent / 2})`
  }
  const x = center('x', box.width),
    y = center('y', box.height)
  const w = box.width / clip.zoom,
    h = box.height / clip.zoom
  // For low-resolution pans, moving by one source pixel can move the output
  // by several pixels. Enlarge first only if the entire picture stays small.
  // A long screenshot or a large zoom always crops before resampling.
  const sw = even((100 * width) / w),
    sh = even((100 * height) / h)
  const moving = !!value.keys && value.keys.length > 1
  const enlarge = moving && sw > asset.width && sw <= 8192 && sh <= 8192 && sw * sh <= 16_777_216
  const before = enlarge ? `scale=${sw}:${sh}` : 'null'
  // Use decoded dimensions here. Asset.width already includes pixel aspect
  // ratio, which need not match the stored number of pixel columns.
  const size = enlarge ? `${width}:${height}` : `'max(1,round(iw*${w / 100}))':'max(1,round(ih*${h / 100}))'`
  const crop = `crop=${size}:'round(iw*(${x})/100-ow/2)':'round(ih*(${y})/100-oh/2)':exact=1`
  const format = asset.still || asset.gif ? opaqueStill : 'format=yuv420p'
  const transform = `${crop},${enlarge ? '' : `scale=${width}:${height},`}setsar=1,${format}`
  // Clone the still before evaluating n. Static photos still transform once.
  return moving ? { fixed: before, animated: ',' + transform } : { fixed: transform, animated: '' }
}
