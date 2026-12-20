import { ParameterError } from './parameters'
import { frameSize } from './frameSize'
import { reframeAt, reframeRect } from './reframe'
import type { Clip, Operation, Project } from './types'

/** Seconds along this effect, not absolute sequence time. Positions are centers
 * on the finished canvas (0–100), not offsets in the free space around a box. */
export type TrackingKey = { time: number; x: number; y: number; auto?: boolean }
export type Tracking = { keys: TrackingKey[]; offset?: number; speed?: number }
export type TrackingDraft = {
  kind: 'mosaic' | 'blur' | 'sticker'
  width: number
  height: number
  strength: number
  keys: TrackingKey[]
}
const eps = 1e-8
const pct = (x: number) => Number.isFinite(x) && x >= 0 && x <= 100
export function validateTracking(value: Tracking) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((n) => !['keys', 'offset', 'speed'].includes(n)) ||
    !Array.isArray(value.keys) ||
    !value.keys.length ||
    value.keys.length > 64
  )
    throw Error('请设置 1 至 64 个跟踪关键帧')
  const { offset = 0, speed = 1 } = value
  if (
    !Number.isFinite(offset) ||
    offset < 0 ||
    offset > Number.MAX_SAFE_INTEGER ||
    !Number.isFinite(speed) ||
    speed < 0.25 ||
    speed > 4
  )
    throw Error('跟踪起始位置或速度无效')
  let last = -1
  for (const [index, k] of value.keys.entries()) {
    if (
      !k ||
      typeof k !== 'object' ||
      Array.isArray(k) ||
      Object.keys(k).some((n) => !['x', 'y', 'time', 'auto'].includes(n)) ||
      !pct(k.x) ||
      !pct(k.y) ||
      !Number.isFinite(k.time) ||
      k.time < 0 ||
      k.time > Number.MAX_SAFE_INTEGER ||
      k.time <= last + eps ||
      (k.auto !== undefined && typeof k.auto !== 'boolean')
    )
      throw new ParameterError(
        'keys[' + index + ']' + (k && pct(k.x) && pct(k.y) ? '.time' : ''),
        '跟踪中心应在 0 至 100 之间，关键帧时间需递增且不能重复',
      )
    last = k.time
  }
}

export function trackingAt(keys: TrackingKey[], time: number) {
  if (!keys.length) return { x: 50, y: 50 }
  const i = keys.findIndex((k) => k.time >= time)
  if (i <= 0) {
    const { x, y } = keys[i < 0 ? keys.length - 1 : 0]
    return { x, y }
  }
  const a = keys[i - 1],
    b = keys[i],
    u = (time - a.time) / (b.time - a.time)
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }
}

// Map the decoded source into the visible canvas. Negative origins are
// intentional when a zoom or a portrait crop pushes edges out of frame.
export function pictureRect(project: Project, clip: Clip, time: number) {
  const asset = project.assets.find((a) => a.id === clip.assetId)!
  const range = clip.motionRange ?? clip
  const u = Math.min(1, Math.max(0, (clip.start + time - range.start) / (range.end - range.start)))
  const zoom = clip.zoom * (1 + ((clip.motion ?? 1) - 1) * u)
  if (project.ratio === '9:16' && clip.reframe) {
    const r = reframeRect(asset, reframeAt(clip.reframe, clip.in + time * clip.speed), zoom)
    return {
      x: (-100 * r.x) / r.width,
      y: (-100 * r.y) / r.height,
      width: 10000 / r.width,
      height: 10000 / r.height,
    }
  }
  const size = frameSize(project, 1080)
  const fit = Math.min(size.width / asset.width, size.height / asset.height) * zoom
  const width = (100 * fit * asset.width) / size.width,
    height = (100 * fit * asset.height) / size.height
  return { x: (100 - width) / 2, y: (100 - height) / 2, width, height }
}

// Remap masks authored on a single shot to its retained portions. A cut
// skips the removed key time. A later rate change follows the source pixels.
export function projectTracking(op: Operation, clips: Clip[], first = 0) {
  const { keys, offset = 0, speed = 1 } = op.tracking!
  const parts: Operation[] = []
  for (let i = first; i < clips.length; i++) {
    const c = clips[i]
    if (c.sourceStart >= op.end - eps) break
    const from = Math.max(c.sourceStart, op.start),
      until = Math.min(c.sourceEnd, op.end)
    if (until - from <= eps) continue
    const start = c.start + (from - c.sourceStart) / c.speed
    const end = c.start + (until - c.sourceStart) / c.speed
    const factor = speed / c.speed
    const lead = (offset + (from - op.start) / speed) * factor
    const previous = parts.at(-1)
    if (
      previous &&
      Math.abs(previous.end - start) < eps &&
      previous.tracking?.speed === c.speed &&
      Math.abs((previous.tracking.offset ?? 0) + start - previous.start - lead) < eps
    ) {
      previous.end = end
      continue
    }
    const remapped = factor === 1 ? keys : keys.map((k) => ({ ...k, time: k.time * factor }))
    parts.push({
      ...op,
      start,
      end,
      tracking: { keys: remapped, speed: c.speed, ...(lead ? { offset: lead } : {}) },
    })
  }
  return parts
}
