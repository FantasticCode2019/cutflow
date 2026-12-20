import { ParameterError } from './parameters'
import type { Asset, Clip, Operation, Project } from './types'

type Focus = { x: number; y: number }
/** Coordinates are percentages of the uncropped picture. Time is absolute
 * file time, so a cut, retime or move never restarts the pan. */
export type ReframeKey = Focus & { time: number; auto?: boolean }
export type Reframe = Focus & { keys?: ReframeKey[] }
const eps = 1e-8
const percentage = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100
const point = (value: Focus) =>
  value && typeof value === 'object' && !Array.isArray(value) && percentage(value.x) && percentage(value.y)

export function validateReframe(value: Reframe) {
  if (!point(value) || Object.keys(value).some((k) => !['x', 'y', 'keys'].includes(k)))
    throw Error('构图中心的横向、纵向位置需要在 0 至 100 之间')
  const { keys } = value
  if (keys === undefined) return
  if (!Array.isArray(keys) || !keys.length || keys.length > 64)
    throw Error('请保留 1 至 64 个构图关键帧，或改用固定构图')
  let last = -1
  for (const [index, k] of keys.entries()) {
    if (
      !point(k) ||
      !Number.isFinite(k.time) ||
      k.time < 0 ||
      k.time > Number.MAX_SAFE_INTEGER ||
      k.time <= last + eps ||
      (k.auto !== undefined && typeof k.auto !== 'boolean') ||
      Object.keys(k).some((n) => !['x', 'y', 'time', 'auto'].includes(n))
    )
      throw new ParameterError(
        'frame.keys[' + index + ']' + (point(k) ? '.time' : ''),
        '请检查构图关键帧的位置，时间需递增且不能重复',
      )
    last = k.time
  }
}

export function reframeAt(value: Reframe, time: number): Focus {
  const keys = value.keys
  if (!keys?.length) return { x: value.x, y: value.y }
  const end = keys.findIndex((k) => k.time >= time)
  if (end <= 0) {
    const { x, y } = end === 0 ? keys[0] : keys[keys.length - 1]
    return { x, y }
  }
  const a = keys[end - 1],
    b = keys[end]
  const u = (time - a.time) / (b.time - a.time)
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }
}

// First constrain the largest portrait window, then zoom around its center.
// Return the top-left corner and extent, in source percentages.
export function reframeRect(asset: Pick<Asset, 'width' | 'height'>, pose: Focus, zoom = 1) {
  const ratio = asset.width / asset.height
  const w = Math.min(100, (100 * 9) / 16 / ratio)
  const h = Math.min(100, (100 * ratio * 16) / 9)
  const width = w / zoom,
    height = h / zoom
  const center = (v: number, extent: number) => Math.min(100 - extent / 2, Math.max(extent / 2, v))
  return { x: center(pose.x, w) - width / 2, y: center(pose.y, h) - height / 2, width, height }
}

// Convert an output selection to the source interval before previewing,
// extracting any model inputs or replacing framing instructions.
export function reframeRange(clip: Clip, [start, end]: [number, number]): Clip {
  if (!(start >= clip.start - eps && start < end && end <= clip.end + eps))
    throw Error('请在同一个主轨片段内选择构图范围')
  const left = Math.max(0, start - clip.start) * clip.speed
  const right = Math.max(0, clip.end - end) * clip.speed
  return {
    ...clip,
    start,
    end,
    in: clip.in + left,
    out: clip.out - right,
    sourceStart: clip.sourceStart + left,
    sourceEnd: clip.sourceEnd - right,
    ...(clip.motion ? { motionRange: clip.motionRange ?? { start: clip.start, end: clip.end } } : {}),
  }
}

export function clipReframe(clip: Clip): Reframe | undefined {
  const r = clip.reframe
  if (!r) return
  if (!r.keys?.length) return { ...r }
  const keys = r.keys
    .filter((k) => k.time >= clip.in - eps && k.time <= clip.out + eps)
    .map((k) => ({ ...k, time: Math.min(clip.out, Math.max(clip.in, k.time)) }))
  // Don't import keys from adjacent shots. Keep the interpolation at the
  // boundaries when the middle of an animated clip was split off.
  const boundary = (time: number): ReframeKey => ({ time, ...reframeAt(r, time), auto: true })
  const first = r.keys[0].time,
    last = r.keys[r.keys.length - 1].time
  if (first < clip.in - eps && last > clip.in + eps && (!keys.length || keys[0].time > clip.in + eps))
    keys.unshift(boundary(clip.in))
  if (
    last > clip.out + eps &&
    first < clip.out - eps &&
    (!keys.length || keys[keys.length - 1].time < clip.out - eps)
  )
    keys.push(boundary(clip.out))
  return keys.length ? { x: r.x, y: r.y, keys } : reframeAt(r, clip.in)
}

// Narrow only active framing instructions on this occurrence. Untouched
// pieces retain their original file clock, including across removed spans.
export function setClipReframe(p: Project, clip: Clip, value: Reframe | undefined): Operation[] {
  if (value) {
    validateReframe(value)
    const index = value.keys?.findIndex((k) => k.time < clip.in - eps || k.time > clip.out + eps) ?? -1
    if (index >= 0) throw new ParameterError('frame.keys[' + index + '].time', '构图关键帧超出当前片段')
  }
  const { sourceStart: start, sourceEnd: end } = clip
  const result: Operation[] = []
  let replaceId: string | undefined
  for (const op of p.operations) {
    if (op.status !== 'applied' || op.kind !== 'reframe' || op.end <= start + eps || op.start >= end - eps) {
      result.push(op)
      continue
    }
    const left = op.start < start - eps,
      right = op.end > end + eps
    if (left) result.push({ ...op, end: start })
    if (right) result.push({ ...op, start: end, id: left ? crypto.randomUUID() : op.id })
    if (!left && !right) replaceId = op.id
  }
  if (value)
    result.push({
      id: replaceId ?? crypto.randomUUID(),
      kind: 'reframe',
      start,
      end,
      status: 'applied',
      reframe: structuredClone(value),
    })
  return result
}
