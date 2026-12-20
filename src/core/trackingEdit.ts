import { ParameterError } from './parameters'
import { editFps } from './editClock'
import { isLayer, type LayerOp } from './layerEditing'
import { layerValues, maxLayerKeys } from './layers'
import { reframeRange } from './reframe'
import { layerTrack } from './trackLocks'
import { outputSpan } from './timeline'
import { trackingAt, validateTracking, type TrackingKey, type TrackingDraft } from './tracking'
import type { Clip, LayerKey, Operation, Project, Timeline } from './types'
const eps = 1e-8
export type TrackingSession = {
  clip: Clip
  initial: TrackingDraft
  target?: Operation
  sticker?: LayerOp
}

function localKeys(keys: TrackingKey[], at: number, duration: number) {
  if (!keys.length) return []
  const end = at + duration
  const local = keys
    .filter((k) => k.time >= at - eps && k.time <= end + eps)
    .map((k) => ({
      ...k,
      time: Math.min(duration, Math.max(0, k.time - at)),
    }))
  // Carry in the interpolated position without importing adjacent keys.
  if (!local.length || (keys[0].time < at - eps && local[0].time > eps))
    local.unshift({ time: 0, ...trackingAt(keys, at), auto: true })
  if (keys.at(-1)!.time > end + eps && local.at(-1)!.time < duration - eps)
    local.push({ time: duration, ...trackingAt(keys, end), auto: true })
  return local
}

export function trackingSession(
  p: Project,
  t: Timeline,
  index: number,
  target?: Operation,
  range?: [number, number],
): TrackingSession {
  const shot = t.clips[index]
  if (!shot) throw Error('请先选择保留在成片中的主轨片段')
  if (p.assets.find((a) => a.id === shot.assetId)?.offline) throw Error('请先连接主轨素材')
  const sticker = isLayer(target) && target.layer.sticker ? target : undefined
  if (target && !sticker && (target.kind !== 'effect' || !['blur', 'mosaic'].includes(target.effect ?? '')))
    throw Error('请选择已放置的贴纸、马赛克或局部模糊')
  if (target && target.status !== 'applied') throw Error('请先启用要跟踪的效果或贴纸')
  if (sticker && p.assets.find((a) => a.id === sticker.assetId)?.offline) throw Error('请先连接贴纸素材')
  if (p.trackLocks?.includes(sticker ? layerTrack(sticker.layer.track) : 'effect'))
    throw Error(sticker ? '贴纸所在叠加轨已锁定，请先解锁' : '效果轨已锁定，请先解锁')
  const span = target ? outputSpan(t, target.start, target.end) : shot
  const start = Math.max(span.start, shot.start),
    end = Math.min(span.end, shot.end)
  if (range && !(range[0] >= start - eps && range[1] <= end + eps && range[0] < range[1]))
    throw Error('请在单个主轨片段和目标的共同时间范围内选择')
  const clip = reframeRange(shot, range ?? [start, end])
  const duration = clip.end - clip.start
  if (duration < 1 / editFps(t.fps) - eps) throw Error('跟踪范围需至少覆盖一帧')
  const kind = sticker ? 'sticker' : target?.effect === 'blur' ? 'blur' : 'mosaic'
  const initial: TrackingDraft = {
    kind,
    width: Number(target?.params?.width ?? 25),
    height: Number(target?.params?.height ?? 30),
    strength: kind === 'blur' ? Number(target?.params?.sigma ?? 16) : Number(target?.params?.block ?? 28),
    keys: [],
  }
  if (sticker) {
    const offset = (sticker.mediaOffset ?? 0) + clip.start - span.start
    const keys = (sticker.layer.keys ?? []).map(({ time, x, y, auto }) => ({
      time,
      x,
      y,
      ...(auto ? { auto } : {}),
    }))
    initial.keys = localKeys(keys, offset, duration)
    return { clip, initial, target, sticker: { ...sticker, mediaOffset: offset } }
  }
  if (target?.tracking) {
    const { offset = 0, speed = 1, keys } = target.tracking
    const factor = speed / clip.speed
    const first = (offset + (clip.sourceStart - target.start) / speed) * factor
    initial.keys = localKeys(
      keys.map((k) => ({ ...k, time: k.time * factor })),
      first,
      duration,
    )
  } else if (target) {
    // The static filter measures its origin in the remaining travel distance.
    const center = (key: string, size: number) => size / 2 + Number(target.params![key]) * (1 - size / 100)
    initial.keys = [{ time: 0, x: center('x', initial.width), y: center('y', initial.height), auto: true }]
  }
  return { clip, initial, target }
}

export function trackingLayer(sticker: Operation, duration: number, keys: TrackingKey[]) {
  if (!isLayer(sticker) || !sticker.layer.sticker) throw Error('请先选择贴纸')
  const { layer, mediaOffset = 0 } = sticker
  const end = mediaOffset + duration
  const original = layer.keys ?? []
  const next: LayerKey[] = []
  // Position edits must not drop opacity, scale or rotation animation.
  const at = new Set(keys.map((k) => mediaOffset + k.time))
  const transforms = original.some(
    (k) => k.scale !== undefined || k.rotation !== undefined || k.opacity !== undefined,
  )
  const retain = (time: number) => {
    if (![...at].some((t) => Math.abs(t - time) <= eps)) at.add(time)
  }
  // The tails are separate layers. Retain only their contribution to
  // non-position transforms where an animation crosses a split boundary.
  if (transforms) {
    for (const k of original) if (k.time >= mediaOffset && k.time <= end) retain(k.time)
    if (original[0].time < mediaOffset && original.at(-1)!.time > mediaOffset) retain(mediaOffset)
    if (original[0].time < end && original.at(-1)!.time > end) retain(end)
  }
  for (const time of at) {
    const key = keys.find((k) => Math.abs(k.time + mediaOffset - time) < eps)
    const pos = trackingAt(keys, time - mediaOffset)
    const old = original.find((k) => Math.abs(k.time - time) < eps)
    const pose = layerValues(layer, time)
    const item: LayerKey = { time, ...pos }
    if (key?.auto || !key) item.auto = true
    if (old?.easing) item.easing = old.easing
    for (const prop of ['scale', 'opacity', 'rotation'] as const)
      if (pose[prop] !== layer[prop]) item[prop] = pose[prop]
    next.push(item)
  }
  if (next.length > maxLayerKeys) throw Error('加上原有动画后，这张贴纸超过 16 个关键帧，请先减少部分关键帧')
  return { ...layer, keys: next.sort((a, b) => a.time - b.time) }
}

export function trackingOperations(p: Project, session: TrackingSession, draft: TrackingDraft) {
  const { clip, target, sticker } = session
  const { kind, width, height, strength, keys } = draft
  validateTracking({ keys })
  const outside = keys.findIndex((k) => k.time > clip.end - clip.start + eps)
  if (outside >= 0) throw new ParameterError('keys[' + outside + '].time', '跟踪关键帧超出所选范围')
  if (sticker) {
    if (kind !== 'sticker') throw Error('请选择贴纸跟随')
    const operation: Operation = {
      ...sticker,
      start: clip.sourceStart,
      end: clip.sourceEnd,
      layer: trackingLayer(sticker, clip.end - clip.start, keys),
    }
    // Split at the chosen edges. Otherwise the first/last new key would
    // pull the original sticker around outside the requested time range.
    const parts = [operation]
    if (target!.start < operation.start - eps)
      parts.unshift({ ...target!, id: crypto.randomUUID(), end: operation.start })
    if (target!.end > operation.end + eps)
      parts.push({
        ...target!,
        id: crypto.randomUUID(),
        start: operation.end,
        mediaOffset: (sticker.mediaOffset ?? 0) + clip.end - clip.start,
      })
    return p.operations.flatMap((o) => (o.id === operation.id ? parts : [o]))
  }
  if (kind !== 'blur' && kind !== 'mosaic') throw Error('请选择马赛克或局部模糊')
  if (
    ![width, height].every((n) => Number.isFinite(n) && n >= 2 && n <= 100) ||
    !Number.isFinite(strength) ||
    (kind === 'blur' ? strength < 1 || strength > 60 : strength < 4 || strength > 96)
  )
    throw Error('请检查遮挡范围与效果强度')
  const pos = (value: number, size: number) =>
    size === 100 ? 50 : Math.min(100, Math.max(0, (100 * (value - size / 2)) / (100 - size)))
  const op: Operation = {
    ...target,
    id: target?.id ?? crypto.randomUUID(),
    kind: 'effect',
    effect: kind,
    status: 'applied',
    start: clip.sourceStart,
    end: clip.sourceEnd,
    params: {
      width,
      height,
      x: pos(keys[0].x, width),
      y: pos(keys[0].y, height),
      [kind === 'blur' ? 'sigma' : 'block']: strength,
    },
    tracking: { keys: structuredClone(keys), speed: clip.speed },
  }
  if (!target || !p.operations.some((o) => o.id === target.id)) return [...p.operations, op]
  const parts = [op]
  if (target.start < op.start - eps) parts.unshift({ ...target, id: crypto.randomUUID(), end: op.start })
  if (target.end > op.end + eps) {
    const right = { ...target, id: crypto.randomUUID(), start: op.end }
    if (target.tracking)
      right.tracking = {
        ...target.tracking,
        offset: (target.tracking.offset ?? 0) + (op.end - target.start) / (target.tracking.speed ?? 1),
      }
    parts.push(right)
  }
  return p.operations.flatMap((o) => (o.id === target.id ? parts : [o]))
}
