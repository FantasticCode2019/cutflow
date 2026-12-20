import { reframeRect, validateReframe, type Reframe } from '../../core/reframe'
import type { Asset, Clip } from '../../core/types'
import { even, opaqueStill } from './format'
import type { Output } from './output'
import { checkRange } from './renderGraph'

// crop's n counts output frames from zero, even when a proof part starts
// mid-shot. Keep the fractional position of every key on that clock.
function focus(value: Reframe, axis: 'x' | 'y', origin: number, step: number, frames: number) {
  if (!value.keys) return String(value[axis])
  const keys = value.keys
  const last = origin + (frames - 1) * step
  const firstKey = Math.max(
    0,
    keys.findLastIndex((k) => k.time <= origin),
  )
  const lastKey = keys.findIndex((k) => k.time >= last)

  // A balanced tree keeps the expression shallow even at the 64-key limit.
  function interval(i: number, j: number): string {
    const a = keys[i],
      b = keys[j]
    if (j - i <= 1) {
      if (a[axis] === b[axis]) return String(a[axis])
      const start = (a.time - origin) / step
      const span = (b.time - a.time) / step
      return `${a[axis]}+(${b[axis] - a[axis]})*clip((n-(${start}))/${span},0,1)`
    }
    const mid = (i + j) >> 1
    const left = interval(i, mid),
      right = interval(mid, j)
    return left === right ? left : `if(lt(n,${(keys[mid].time - origin) / step}),${left},${right})`
  }
  return interval(firstKey, lastKey < 0 ? keys.length - 1 : lastKey)
}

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
    const position = focus(value, axis, origin, step, frames)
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
