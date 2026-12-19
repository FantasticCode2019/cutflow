import type { LayerKey, Overlay, VideoLayer } from './types'

export const layerTracks = [1, 2, 3, 4] as const
export const maxLayerKeys = 16
const epsilon = 1e-8

type Size = { width: number; height: number }
type Point = Pick<VideoLayer, 'x' | 'y'>
type Pose = Pick<VideoLayer, 'x' | 'y' | 'scale' | 'rotation'>

export function layerSize(asset: Size, frame: Size, scale: number): Size {
  const factor = (Math.min(frame.width / asset.width, frame.height / asset.height) * scale) / 100
  const even = (size: number) => Math.max(2, Math.round((size * factor) / 2) * 2)
  return { width: even(asset.width), height: even(asset.height) }
}

export function validateLayer(layer: VideoLayer, duration: number) {
  const range = (n: number, min: number, max: number) => Number.isFinite(n) && n >= min && n <= max
  const point = (p: Point) => p && range(p.x, 0, 100) && range(p.y, 0, 100)
  if (!layer || !Number.isInteger(layer.track) || !range(layer.track, 1, layerTracks.length))
    throw Error('请选择有效的叠加轨道')
  if (
    !point(layer) ||
    !range(layer.scale, 5, 200) ||
    !range(layer.rotation, -180, 180) ||
    !range(layer.opacity, 0, 100)
  )
    throw Error('叠加画面的位置、缩放、旋转或不透明度超出范围')
  const keys = layer.keys
  if (keys === undefined) return
  if (
    !Array.isArray(keys) ||
    !keys.length ||
    keys.length > maxLayerKeys ||
    keys.some(
      (k, i) =>
        !point(k) || !range(k.time, 0, duration + epsilon) || (i && k.time <= keys[i - 1].time + epsilon),
    )
  )
    throw Error('位置关键帧应在素材时长内，按时间先后排列，最多 ' + maxLayerKeys + ' 个')
}

export function layerPosition(layer: VideoLayer, time: number): Point {
  const keys = layer.keys
  if (!keys?.length) return { x: layer.x, y: layer.y }
  const i = keys.findIndex((k) => k.time >= time)
  if (i <= 0) {
    const { x, y } = keys[i === 0 ? 0 : keys.length - 1]
    return { x, y }
  }
  const a = keys[i - 1],
    b = keys[i]
  const t = (time - a.time) / (b.time - a.time)
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

// Treat adjustments within half a 30 fps frame as edits of the same point.
export function keyAt(layer: VideoLayer, time: number) {
  return layer.keys?.find((k) => Math.abs(k.time - time) <= 1 / 60 + epsilon)
}

export function setLayerKey(
  layer: VideoLayer,
  time: number,
  point: Point = layerPosition(layer, time),
): VideoLayer {
  const existing = keyAt(layer, time)
  const keys: LayerKey[] = (layer.keys ?? []).filter((k) => k !== existing)
  if (keys.length >= maxLayerKeys) throw Error('每个画面最多添加 ' + maxLayerKeys + ' 个位置关键帧')
  keys.push({ time: existing?.time ?? time, x: point.x, y: point.y })
  return { ...layer, keys: keys.sort((a, b) => a.time - b.time) }
}

export function layerPose(layer: VideoLayer, time: number, patch: Partial<Pose>): VideoLayer {
  const { x, y, ...other } = patch
  const next = { ...layer, ...other }
  if (x === undefined && y === undefined) return next
  const point = layerPosition(layer, time)
  point.x = x ?? point.x
  point.y = y ?? point.y
  return layer.keys?.length ? setLayerKey(next, time, point) : { ...next, ...point }
}

// Keep legacy full-frame inserts in their original order, below the video tracks.
export function stackLayers(overlays: Overlay[]) {
  const ends = new Map<number, number>()
  overlays.sort((a, b) => (a.layer?.track ?? 0) - (b.layer?.track ?? 0) || (a.layer ? a.start - b.start : 0))
  for (const { layer, start, end } of overlays) {
    if (!layer) continue
    if ((ends.get(layer.track) ?? 0) > start + epsilon)
      throw Error('叠加 ' + layer.track + ' 在这段时间已有画面，请更换轨道或调整时间')
    ends.set(layer.track, end)
  }
}
