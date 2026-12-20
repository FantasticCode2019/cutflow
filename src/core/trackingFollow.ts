import { followSamples, reframeRequest } from './reframeFollow'
import { pictureRect, validateTracking, type TrackingKey } from './tracking'
import type { Clip, Project } from './types'

const eps = 1e-8

type Gap = { start: number; end: number; at: number }

// The editor seeks within the selection. CLI users seek on the output timeline.
export class TrackingGapError extends Error {
  readonly reviewRanges: Gap[]
  constructor(
    readonly ranges: Gap[],
    offset: number,
    readonly outside: boolean,
  ) {
    const absolute = ranges.map(({ start, end, at }) => ({
      start: start + offset,
      end: end + offset,
      at: at + offset,
    }))
    const labels = absolute.map(({ start, end }) => start.toFixed(3) + '–' + end.toFixed(3) + ' 秒')
    const issue = outside ? '跟踪目标超出成片画面' : '部分画面未找到跟踪目标'
    super(issue + '，未采用建议。请逐帧复核成片第 ' + labels.join('、'))
    this.reviewRanges = absolute
  }
}

function visible(value: number) {
  if (!Number.isFinite(value) || value < -eps || value > 100 + eps) return null
  return Math.min(100, Math.max(0, value))
}

// The model sees only numbered source thumbnails. Map each answer through
// the crop and zoom visible at that instant before merging local corrections.
export function trackingRequest(project: Project, clip: Clip, keys: TrackingKey[], subject: string) {
  const asset = project.assets.find((a) => a.id === clip.assetId)
  const duration = clip.end - clip.start
  if (
    !asset ||
    !Number.isFinite(duration) ||
    duration <= eps ||
    !Number.isFinite(clip.speed) ||
    clip.speed < 0.25 ||
    clip.speed > 4 ||
    Math.abs((clip.out - clip.in) / clip.speed - duration) > 1e-6
  )
    throw Error('请先选择有效的跟踪片段')
  if (keys.length) validateTracking({ keys })
  if (keys.some((k) => k.time > duration + eps)) throw Error('跟踪关键帧超出片段范围')
  const request = reframeRequest(asset, clip, undefined, subject)
  const { times, payload } = request
  const manual = keys.filter((k) => !k.auto).map((k) => ({ ...k }))
  const margin = Math.min(0.15, duration / (2 * times.length))
  const samples = times.map((source) => {
    const time = (source - clip.in) / clip.speed
    const keep = manual.every((k) => Math.abs(k.time - time) > margin)
    return { time, keep, rect: pictureRect(project, clip, time) }
  })
  const available = samples.filter((s) => s.keep).length
  if (!available) throw Error('已有手动关键帧覆盖全部采样点，请保留手动跟踪或先移除部分关键帧')
  if (manual.length + available > 64) throw Error('跟踪关键帧将超过 64 个，请先减少手动关键帧')

  return {
    times,
    payload,
    decode(raw: unknown): TrackingKey[] {
      // Framing can bridge an unknown center. Masking a different target or
      // silently skipping a missing sample could leave sensitive content visible.
      let centers
      try {
        centers = followSamples(raw, times)
      } catch {
        throw Error('模型未返回有效的跟踪位置，请确认主体持续可见或改用手动关键帧')
      }
      const next = [...manual]
      const gaps: Gap[] = []
      let outside = false
      let gap: Gap | undefined
      for (const [i, center] of centers.entries()) {
        const { rect, keep, time } = samples[i]
        const x = center && visible(rect.x + (rect.width * center.x) / 100)
        const y = center && visible(rect.y + (rect.height * center.y) / 100)
        if (x === null || y === null) {
          // Review the entire span between known good samples. Do not bridge a
          // missing point even when a nearby manual key would replace it.
          if (center) outside = true
          if (!gap) {
            gap = { start: samples[i - 1]?.time ?? 0, end: duration, at: time }
            gaps.push(gap)
          }
          continue
        }
        if (gap) {
          gap.end = time
          gap = undefined
        }
        if (keep) next.push({ time, x, y, auto: true })
      }
      if (gaps.length) throw new TrackingGapError(gaps, clip.start, outside)
      next.sort((a, b) => a.time - b.time)
      validateTracking({ keys: next })
      return next
    },
  }
}
