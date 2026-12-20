import { ParameterError } from './parameters'
import type { LayerEasing, LayerKey, Overlay, VideoLayer } from './types'

export const layerTracks = [1, 2, 3, 4] as const
export const maxLayerKeys = 16
const epsilon = 1e-8

type Size = { width: number; height: number }
type Point = Pick<VideoLayer, 'x' | 'y'>
type Pose = Omit<VideoLayer, 'track' | 'keys' | 'sticker'>

export const layerRanges = {
  x: [0, 100],
  y: [0, 100],
  scale: [5, 200],
  rotation: [-180, 180],
  opacity: [0, 100],
} as const
const poseFields = Object.keys(layerRanges) as (keyof Pose)[]

const curves: Record<LayerEasing, (t: number) => number> = {
  linear: (t) => t,
  'ease-in': (t) => t * t,
  'ease-out': (t) => 1 - (1 - t) ** 2,
  'ease-in-out': (t) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2),
  hold: (t) => (t < 1 ? 0 : 1),
}
export const layerEasings = Object.keys(curves) as LayerEasing[]

export function layerSize(asset: Size, frame: Size, scale: number): Size {
  const factor = (Math.min(frame.width / asset.width, frame.height / asset.height) * scale) / 100
  const even = (size: number) => Math.max(2, Math.round((size * factor) / 2) * 2)
  return { width: even(asset.width), height: even(asset.height) }
}

function validatePose(pose: Pose | LayerKey, keyPath?: string) {
  for (const field of poseFields) {
    const n = pose[field]
    if (keyPath && n === undefined && field !== 'x' && field !== 'y') continue
    const [min, max] = layerRanges[field]
    if (n === undefined || !Number.isFinite(n) || n < min || n > max)
      throw new ParameterError(
        (keyPath ?? 'layer') + '.' + field,
        (keyPath ? '关键帧' : '叠加画面') + '变换范围应在 ' + min + ' 到 ' + max + ' 之间',
      )
  }
}

export function validateLayer(layer: VideoLayer, duration: number) {
  if (!layer || !layerTracks.some((t) => t === layer.track))
    throw new ParameterError('layer.track', '请选择有效的叠加轨道')
  if (layer.sticker !== undefined && typeof layer.sticker !== 'boolean')
    throw new ParameterError('layer.sticker', '贴纸标记无效')
  validatePose(layer)
  const keys = layer.keys
  if (keys === undefined) return
  if (!Array.isArray(keys) || !keys.length || keys.length > maxLayerKeys)
    throw new ParameterError('layer.keys', '请检查关键帧数量，每段最多 ' + maxLayerKeys + ' 个')
  for (const [i, key] of keys.entries()) {
    const path = 'layer.keys[' + i + ']'
    if (!key) throw new ParameterError(path, '关键帧无效')
    if (!(Number.isFinite(key.time) && key.time >= 0 && key.time <= duration + epsilon))
      throw new ParameterError(path + '.time', '关键帧时间超出素材范围')
    if (i && key.time <= keys[i - 1].time + epsilon)
      throw new ParameterError(path + '.time', '请检查关键帧的时间顺序，须晚于上一帧')
    validatePose(key, path)
    if (key.easing !== undefined && (typeof key.easing !== 'string' || !Object.hasOwn(curves, key.easing)))
      throw new ParameterError(path + '.easing', '关键帧缓动类型无效')
    if (key.auto !== undefined && typeof key.auto !== 'boolean')
      throw new ParameterError(path + '.auto', '关键帧跟踪标记无效')
  }
}

// All five properties share the original media clock, even across a split.
// Read missing values from the base pose so old position-only edits stay intact.
export function layerValues(layer: VideoLayer, time: number): Pose {
  const keys = layer.keys
  if (!keys?.length) {
    const { x, y, scale, rotation, opacity } = layer
    return { x, y, scale, rotation, opacity }
  }
  const i = keys.findIndex((k) => k.time > time + epsilon)
  const a = keys[i < 0 ? keys.length - 1 : Math.max(0, i - 1)]
  const b = i > 0 ? keys[i] : a
  const t = b === a ? 0 : curves[a.easing ?? 'linear'](Math.max(0, time - a.time) / (b.time - a.time))
  const value = (prop: keyof Pose) => {
    const from = a[prop] ?? layer[prop]
    return from + ((b[prop] ?? layer[prop]) - from) * t
  }
  return {
    x: value('x'),
    y: value('y'),
    scale: value('scale'),
    rotation: value('rotation'),
    opacity: value('opacity'),
  }
}

export function layerPosition(layer: VideoLayer, time: number): Point {
  const { x, y } = layerValues(layer, time)
  return { x, y }
}

// Only edits within half a project frame address the same key.
export function keyAt(layer: VideoLayer, time: number, rate = 30) {
  let closest: LayerKey | undefined
  let distance = 0.5 / rate + epsilon
  for (const key of layer.keys ?? []) {
    const delta = Math.abs(key.time - time)
    if (delta <= distance) {
      closest = key
      distance = delta
    }
  }
  return closest
}

export function setLayerKey(
  layer: VideoLayer,
  time: number,
  patch: Partial<Pose> = {},
  rate = 30,
): VideoLayer {
  const existing = keyAt(layer, time, rate)
  const keys: LayerKey[] = (layer.keys ?? []).filter((k) => k !== existing)
  if (keys.length >= maxLayerKeys) throw Error('每个画面最多添加 ' + maxLayerKeys + ' 个关键帧')
  const at = existing?.time ?? time
  const pose = { ...layerValues(layer, at), ...patch }
  const key: LayerKey = { time: at, x: pose.x, y: pose.y }
  // Store sparse keys so a position-only edit remains readable by v3.
  for (const prop of ['scale', 'rotation', 'opacity'] as const) {
    if (pose[prop] !== layer[prop]) key[prop] = pose[prop]
  }
  if (existing?.easing) key.easing = existing.easing
  if (existing?.auto && patch.x === undefined && patch.y === undefined) key.auto = true
  keys.push(key)
  return { ...layer, keys: keys.sort((a, b) => a.time - b.time) }
}

export function layerPose(layer: VideoLayer, time: number, patch: Partial<Pose>, rate = 30): VideoLayer {
  return layer.keys?.length ? setLayerKey(layer, time, patch, rate) : { ...layer, ...patch }
}

export function setLayerEasing(layer: VideoLayer, time: number, easing: LayerEasing, rate = 30): VideoLayer {
  const current = keyAt(layer, time, rate)
  if (!current) throw Error('请先定位到要设置缓动的关键帧')
  if ((current.easing ?? 'linear') === easing) return layer
  const { easing: _, ...key } = current
  const next = easing === 'linear' ? key : { ...key, easing }
  return { ...layer, keys: layer.keys!.map((k) => (k === current ? next : k)) }
}

export function removeLayerKey(layer: VideoLayer, time: number, rate = 30): VideoLayer {
  const current = keyAt(layer, time, rate)
  if (!current) return layer
  const keys = layer.keys!.filter((k) => k !== current)
  if (keys.length) return { ...layer, keys }
  return { ...layer, ...layerValues(layer, current.time), keys: undefined }
}

// Keep legacy full-frame inserts in their original order, below the video tracks.
export function stackLayers(overlays: Overlay[]) {
  const ends = new Map<number, number>()
  overlays.sort((a, b) => (a.layer?.track ?? 0) - (b.layer?.track ?? 0) || (a.layer ? a.start - b.start : 0))
  for (const { layer, start, end } of overlays) {
    if (!layer) continue
    if ((ends.get(layer.track) ?? 0) > start + epsilon)
      throw new ParameterError(
        'layer.track',
        '叠加 ' + layer.track + ' 在这段时间已有画面，请更换轨道或调整时间',
      )
    ends.set(layer.track, end)
  }
}
