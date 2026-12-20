import { validateReframe, type Reframe, type ReframeKey } from './reframe'
import type { Asset, Clip } from './types'

export const maxFollowFrames = 8

export function followSubject(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 100 ||
    /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)
  )
    throw Error('请用 1 至 100 字的单行文字描述跟随主体')
  return value.trim()
}

type Range = Pick<Clip, 'assetId' | 'in' | 'out'>

function samples(asset: Asset, clip: Range) {
  const length = clip.out - clip.in
  if (
    asset.kind !== 'video' ||
    asset.offline ||
    asset.id !== clip.assetId ||
    !Number.isFinite(asset.duration) ||
    !Number.isFinite(clip.in) ||
    !Number.isFinite(clip.out) ||
    clip.in < 0 ||
    clip.out > asset.duration + 1e-8 ||
    length <= 1e-8
  )
    throw Error('请先选中有效且在线的视频片段')
  if (asset.still) return [clip.in]
  const fps = Number.isFinite(asset.fps) && asset.fps > 0 ? asset.fps : 30
  const count = Math.min(
    maxFollowFrames,
    Math.ceil(length * 2) + 1,
    Math.max(1, Math.floor(length * fps + 1e-8)),
  )
  if (count === 1) return [clip.in]
  // The out point belongs to the next cut. Leave at least one frame of
  // headroom for non-integral seek positions at the end of this shot.
  const last = length - Math.min(length / 2, Math.max(1.5 / fps, 0.08))
  return Array.from({ length: count }, (_, i) => clip.in + (last * i) / (count - 1))
}

export function followSamples(raw: unknown, times: number[]) {
  const rows = (raw as { centers?: unknown } | null)?.centers
  if (!Array.isArray(rows) || rows.length !== times.length || Object.keys(raw as object).length !== 1)
    throw Error('模型返回的构图数量与画面不匹配，请使用支持图像输入的模型重试')
  const result: (ReframeKey | null)[] = []
  for (const [i, row] of rows.entries()) {
    if (
      !row ||
      typeof row !== 'object' ||
      Array.isArray(row) ||
      Object.keys(row).some((name) => !['id', 'x', 'y'].includes(name)) ||
      row.id !== i + 1
    )
      throw Error('模型返回的构图编号或格式无效，请重试')
    const { x, y } = row
    if (x === null && y === null) {
      result.push(null)
      continue
    }
    if (![x, y].every((v) => Number.isFinite(v) && v >= 0 && v <= 100))
      throw Error('模型返回的主体位置无效，请重试')
    result.push({ time: times[i], x, y, auto: true })
  }
  return result
}

// Only numbered images and the subject are sent. Timing, filenames and all
// manual edits stay local. The model cannot issue edits outside the clip.
export function reframeRequest(asset: Asset, clip: Range, current: Reframe | undefined, subject: string) {
  const times = samples(asset, clip)
  const payload = { subject: followSubject(subject), frames: times.map((_, i) => ({ id: i + 1 })) }
  if (current) validateReframe(current)
  const manual = current?.keys
    ? current.keys.filter((k) => !k.auto).map((k) => ({ ...k }))
    : current
      ? [{ time: clip.in, x: current.x, y: current.y }]
      : []
  if (manual.some((k) => k.time < clip.in || k.time > clip.out)) throw Error('手动构图超出片段范围')
  if (manual.length >= 64 || (manual.length && times.length === 1))
    throw Error('请先移除固定构图或部分手动关键帧，再使用智能跟随')
  return {
    payload,
    times,
    decode(raw: unknown): Reframe {
      // Avoid a one-frame jump back to an automatic suggestion immediately
      // beside a manual correction. Reanalysis only replaces automatic keys.
      const margin = Math.min(0.15, (clip.out - clip.in) / (2 * times.length))
      const found = followSamples(raw, times).filter((k) => k !== null)
      if (!found.length) throw Error('没有找到指定主体，请换个描述或手动构图')
      const added = found.filter((k) => manual.every((m) => Math.abs(m.time - k.time) > margin))
      if (!added.length) throw Error('已保留手动构图，没有可添加的自动关键帧')
      if (manual.length + added.length > 64) throw Error('关键帧超过 64 个，请先减少手动构图点')
      const keys = [...manual, ...added].sort((a, b) => a.time - b.time)
      const next = { x: keys[0].x, y: keys[0].y, keys }
      validateReframe(next)
      return next
    },
  }
}
