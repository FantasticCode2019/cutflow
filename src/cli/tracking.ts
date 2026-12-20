import { createHash } from 'node:crypto'
import { trackingSession, trackingOperations } from '../core/trackingEdit'
import { validateTracking, type TrackingDraft, type TrackingKey } from '../core/tracking'
import type { Project, Timeline } from '../core/types'
import { editParameters } from '../core/editParameters'
import { invalid, text } from './io'

export const trackingFields = Object.keys(editParameters.tracking.schema.properties!).filter(
  (key) => key !== 'kind',
)
export function trackingInput(p: Project, t: Timeline, data: Record<string, unknown>) {
  const { clip, id, start, end } = data
  if (typeof clip !== 'number' || !Number.isSafeInteger(clip) || clip < 1 || clip > t.clips.length)
    invalid('请指定主轨片段编号 clip，从 1 开始', 'clip')
  const operationId = id === undefined ? undefined : text(id, 'id')
  const op = operationId === undefined ? undefined : p.operations.find((o) => o.id === operationId)
  if (id !== undefined && !op) invalid('找不到目标操作，请用 info --full 查询 id', 'id')
  let range: [number, number] | undefined
  if (start !== undefined || end !== undefined) {
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end <= start
    )
      invalid('请提供有效的成片秒数 start 和 end')
    range = [start, end]
  }
  const session = trackingSession(p, t, clip - 1, op, range)
  const { initial, sticker } = session
  const target = data.target === undefined ? initial.kind : data.target
  if (target !== 'mosaic' && target !== 'blur' && target !== 'sticker')
    invalid('target 仅支持 mosaic、blur 或 sticker')
  if ((target === 'sticker') !== !!sticker) invalid('贴纸跟随必须提供现有贴纸的操作 id')
  if (sticker && [data.width, data.height, data.strength].some((v) => v !== undefined))
    invalid('跟随贴纸使用原有尺寸，不接受遮挡参数')
  function number(value: unknown, defaultValue: number, min: number, max: number, label: string) {
    if (value === undefined) return defaultValue
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
      invalid(label + ' 需在 ' + min + ' 到 ' + max + ' 之间')
    return value
  }
  const width = number(data.width, initial.width, 2, 100, 'width')
  const height = number(data.height, initial.height, 2, 100, 'height')
  const strength =
    target === 'blur'
      ? number(data.strength, initial.kind === 'blur' ? initial.strength : 16, 1, 60, 'strength')
      : number(data.strength, initial.kind === 'mosaic' ? initial.strength : 28, 4, 96, 'strength')
  const options = {
    clip,
    target,
    ...(op ? { id: op.id } : {}),
    ...(range ? { start, end } : {}),
    ...(sticker ? {} : { width, height, strength }),
  }
  const kind: TrackingDraft['kind'] = target
  const main = p.assets.find((a) => a.id === session.clip.assetId)!
  const source = createHash('sha256')
    .update(
      JSON.stringify([
        p.revision,
        p.ratio,
        p.fps,
        main.fingerprint ?? main.path,
        main.width,
        main.height,
        session.clip,
        op,
        options,
      ]),
    )
    .digest('hex')
  function apply(keys: unknown) {
    validateTracking({ keys: keys as TrackingKey[] })
    const draft: TrackingDraft = {
      kind,
      width,
      height,
      strength,
      keys: keys as TrackingKey[],
    }
    return trackingOperations(p, session, draft)
  }
  return { session, main, source, options, apply }
}

export function trackingEdit(p: Project, t: Timeline, step: Record<string, unknown>) {
  const { apply } = trackingInput(p, t, step)
  return { ...p, operations: apply(step.keys) }
}
