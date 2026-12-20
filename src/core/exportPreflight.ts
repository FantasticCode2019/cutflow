import { frameClock, type FrameClock } from './encoding'
import { exportWindow } from './exportRange'
import { layerSize, layerValues } from './layers'
import type { PreflightIssue } from './quality'
import { renderInputs } from './renderInputs'
import type { Cue, Project, Timeline } from './types'

type Size = { width: number; height: number }
type Span = { start: number; end: number }
type Window = ReturnType<typeof exportWindow>
type Box = Size & { x: number; y: number; opacity: number }
type Visual = Window & {
  name: string
  order: number
  caption?: boolean
  keys?: number[]
  box: (frame: number) => Box
}
const maxWarnings = 100

// Use the exact same dependencies as render(). A missing shot outside the
// window, a muted soundtrack or a fully hidden overlay may not be needed.
function missingMedia(project: Project, t: Timeline, clock: FrameClock, window?: Window) {
  if (!project.assets.some((a) => a.offline)) return []
  const scope = renderInputs(project.assets, t, clock, window)
  const missing = project.assets.filter((a) => a.offline && scope.ids.has(a.id))
  const firstUse = new Map<string, Span>()
  const offset = scope.origin / clock.fps
  const from = window ? window.fromFrame / clock.fps : 0
  const to = window ? window.toFrame / clock.fps : t.duration
  const { clips, overlays, music, effects } = scope.timeline
  for (const list of [clips, overlays, music, effects]) {
    for (const item of list ?? []) {
      const id = item.assetId
      if (!id) continue
      const start = Math.max(from, item.start + offset)
      const end = Math.min(to, item.end + offset)
      if (start < end && (firstUse.get(id)?.start ?? Infinity) > start) firstUse.set(id, { start, end })
    }
  }
  return missing.map((asset): PreflightIssue => ({
    kind: 'offline',
    blocking: true,
    message: (window ? '选区' : '全片') + '使用了离线素材，请重新连接 · ' + asset.name,
    ...firstUse.get(asset.id),
  }))
}

// Layout estimates deliberately require no DOM or native fonts. Use the same
// anchor, padding, wrapping width and peak emphasis scale as captionPaint.
function estimateLines(text: string, font: number, wrap: number) {
  let lines = 1,
    line = 0,
    widest = 0
  for (const char of text) {
    const advance = font * (char.charCodeAt(0) < 128 ? 0.56 : 1)
    if (char === '\n' || (line && line + advance > wrap)) {
      lines++
      line = 0
    }
    if (char !== '\n') line += advance
    widest = Math.max(widest, line)
  }
  return { widest, lines }
}

function captionBox(cue: Cue, size: Size) {
  const { width: w, height: h } = size
  const style = cue.captionStyle
  const unit = Math.min(w, h) / 1080
  const font = style ? style.size * unit : Math.round(Math.min(w, h) * (cue.emphasis ? 0.083 : 0.059))
  const safe = (style?.safeArea ?? 6) / 100
  const peak = cue.emphasis ? 1.05 : 1
  const stroke = style ? style.strokeWidth * unit : font * 0.12
  const padX = stroke + (style?.backgroundOpacity ? font * 0.76 : 0)
  const padY = stroke + (style?.backgroundOpacity ? font * 0.36 : 0)
  const wrap = style ? (w * (1 - 2 * safe)) / peak - padX : w * 0.88
  const { widest, lines } = estimateLines(cue.text, font, wrap)
  const leading = style?.lineHeight ?? (cue.emphasis ? 1.22 : 1.35)
  const width = (widest + padX) * peak
  const height = ((1.05 + (lines - 1) * leading) * font + padY) * peak
  const x = (w * (style?.x ?? 50)) / 100
  const y = style
    ? (h * style.y) / 100
    : cue.emphasis
      ? h / 2
      : h * 0.895 - font * (0.305 + ((lines - 1) * leading) / 2)
  const fit = style ? Math.min(1, (w * (1 - 2 * safe)) / width, (h * (1 - 2 * safe)) / height) : 1
  function center(value: number, dimension: number, extent: number) {
    const edge = dimension * safe + (extent * fit) / 2
    return Math.max(edge, Math.min(dimension - edge, value))
  }
  const cx = center(x, w, width),
    cy = center(y, h, height)
  return {
    warning:
      fit < 0.99
        ? '文字过多，导出时可能缩小字号'
        : Math.abs(cx - x) > 1 || Math.abs(cy - y) > 1
          ? style
            ? '位置接近画面边缘，导出时可能自动移入安全区'
            : '文字可能超出字幕安全区'
          : undefined,
    box: { x: style ? cx : x, y: style ? cy : y, width: width * fit, height: height * fit, opacity: 100 },
  }
}

// Compare only the visible area of the lower layer. A small logo over a
// full-frame picture is expected. Covering that logo is worth reviewing.
function obscured(bottom: Box, top: Box, size: Size) {
  if (bottom.opacity < 10 || top.opacity < 25) return false
  function overlap(axis: 'x' | 'y', dim: keyof Size) {
    const left = Math.max(0, bottom[axis] - bottom[dim] / 2)
    const right = Math.min(size[dim], bottom[axis] + bottom[dim] / 2)
    const shared = Math.min(right, top[axis] + top[dim] / 2) - Math.max(left, top[axis] - top[dim] / 2)
    return right > left ? Math.max(0, shared) / (right - left) : 0
  }
  return overlap('x', 'width') * overlap('y', 'height') * top.opacity >= 25
}

// Bound work by keyframes, not movie duration. Include the last frame before
// a held key changes and sample intermediate poses along each motion segment.
function obscuredAt(bottom: Visual, top: Visual, size: Size, from: number, to: number) {
  const changes = [...(bottom.keys ?? []), ...(top.keys ?? [])].filter((f) => f > from && f < to)
  let start = from
  for (const end of [...changes.sort((a, b) => a - b), to]) {
    if (end <= start) continue
    const samples = bottom.keys || top.keys ? Math.min(24, end - start) : 1
    for (let i = 0; i < samples; i++) {
      const frame = samples === 1 ? start : start + Math.round(((end - start - 1) * i) / (samples - 1))
      if (obscured(bottom.box(frame), top.box(frame), size)) return frame
    }
    start = end
  }
}

function visualWarnings(project: Project, t: Timeline, size: Size, clock: FrameClock, window: Window) {
  const { fromFrame, toFrame } = window
  const { fps, first } = clock
  const warnings: PreflightIssue[] = []
  const visuals: Visual[] = []
  const assets = new Map(project.assets.map((a) => [a.id, a]))
  const span = (item: Span) => ({
    fromFrame: Math.max(fromFrame, first(item.start)),
    toFrame: Math.min(toFrame, first(item.end)),
  })
  const warn = (kind: 'caption' | 'overlap', message: string, from: number, to: number) => {
    if (warnings.length <= maxWarnings)
      warnings.push({
        kind,
        message,
        blocking: false,
        start: from / fps,
        end: Math.min(t.duration, to / fps),
      })
  }
  // Order mirrors render(): numbered overlays, picture effects, then the
  // caption stream. All coordinates below are output pixels at export time.
  for (const o of t.overlays ?? []) {
    const range = span(o)
    const asset = assets.get(o.assetId),
      layer = o.layer
    if (!asset || range.toFrame <= range.fromFrame) continue
    if (!layer) {
      visuals.push({
        ...range,
        order: visuals.length,
        name: '补充画面',
        box: () => ({ ...size, x: size.width / 2, y: size.height / 2, opacity: 100 }),
      })
      continue
    }
    const start = o.start - (o.mediaOffset ?? 0)
    visuals.push({
      ...range,
      order: visuals.length,
      name: (layer.sticker ? '贴纸' : '叠加') + ' ' + layer.track,
      keys: layer.keys?.map((k) => first(start + k.time)),
      box(frame) {
        const pose = layerValues(layer, frame / fps - start)
        const { width, height } = layerSize(asset, size, pose.scale)
        const a = (pose.rotation * Math.PI) / 180
        const c = Math.abs(Math.cos(a)),
          s = Math.abs(Math.sin(a))
        return {
          x: (size.width * pose.x) / 100,
          y: (size.height * pose.y) / 100,
          width: width * c + height * s,
          height: width * s + height * c,
          opacity: pose.opacity,
        }
      },
    })
  }
  for (const effect of t.effects ?? []) {
    const range = span(effect)
    const asset = assets.get(effect.assetId ?? ''),
      p = effect.params
    if (!asset || !p || range.toFrame <= range.fromFrame) continue
    const camera = effect.effect === 'camera'
    if (!camera && effect.effect !== 'pip' && effect.effect !== 'key') continue
    const width = camera
      ? size.width
      : Math.min((size.width * Number(p.width)) / 100, (size.height * asset.width) / asset.height)
    const height = camera ? size.height : (width * asset.height) / asset.width
    const box = {
      width,
      height,
      opacity: camera ? 100 : Number(p.opacity),
      x: width / 2 + (camera ? 0 : ((size.width - width) * Number(p.x)) / 100),
      y: height / 2 + (camera ? 0 : ((size.height - height) * Number(p.y)) / 100),
    }
    visuals.push({
      ...range,
      name: camera ? '切换机位' : effect.effect === 'key' ? '抠像' : '画中画',
      order: visuals.length,
      box: () => box,
    })
  }
  for (const [index, cue] of t.captions.entries()) {
    const range = span(cue)
    if (range.toFrame <= range.fromFrame) continue
    const name = '字幕 ' + (index + 1)
    const { warning, box } = captionBox(cue, size)
    if (warning) warn('caption', name + ' · ' + warning, range.fromFrame, range.toFrame)
    if (first(cue.start) < fromFrame || (toFrame < clock.frame(t.duration) && first(cue.end) > toFrame))
      warn('caption', name + ' · 选区只包含这条字幕的一部分', range.fromFrame, range.toFrame)
    visuals.push({ ...range, order: visuals.length, name, caption: true, box: () => box })
  }

  // Animated subtitles use the graphics pass above ordinary captions.
  // Its design grid is 1000px on the short edge, sampled at 30 fps.
  for (const effect of t.effects ?? []) {
    if (effect.effect !== 'subtitle' || !effect.text) continue
    const tick = (time: number) => Math.ceil(time * 30 - 1e-7) / 30
    const range = span({ start: tick(effect.start), end: tick(effect.end) })
    if (range.toFrame <= range.fromFrame) continue
    const font = (61 * Math.min(size.width, size.height)) / 1000
    const { widest, lines } = estimateLines(effect.text, font, size.width * 0.82)
    const fit = Math.min(1, (size.height * 0.43) / (lines * font * 1.26))
    const height = lines * font * 1.26 * fit
    const box = {
      x: size.width / 2,
      y: size.height * 0.91 - height / 2,
      width: widest * fit,
      height,
      opacity: 100,
    }
    visuals.push({ ...range, order: visuals.length, name: '动画字幕', box: () => box })
    if (fit < 0.99) warn('caption', '动画字幕文字过多，导出时可能缩小字号', range.fromFrame, range.toFrame)
  }
  let active: Visual[] = []
  for (const current of visuals.sort((a, b) => a.fromFrame - b.fromFrame)) {
    const from = current.fromFrame
    active = active.filter((a) => a.toFrame > from)
    for (const previous of active) {
      const [bottom, top] = previous.order < current.order ? [previous, current] : [current, previous]
      const to = Math.min(bottom.toFrame, top.toFrame)
      // FFmpeg's sparse caption manifest replaces the entire previous cue,
      // even if the two text boxes would not touch.
      if (bottom.caption && top.caption) warn('overlap', top.name + ' 会覆盖' + bottom.name, from, to)
      else {
        const frame = obscuredAt(bottom, top, size, from, to)
        if (frame !== undefined)
          warn(
            'overlap',
            top.name + ' 可能遮挡' + bottom.name,
            frame,
            bottom.keys || top.keys ? frame + 1 : to,
          )
      }
      if (warnings.length > maxWarnings) break
    }
    if (warnings.length > maxWarnings) break
    active.push(current)
  }
  const ordered = warnings.sort((a, b) => a.start! - b.start!)
  if (ordered.length > maxWarnings) {
    ordered.length = maxWarnings
    ordered[maxWarnings - 1].message += '（仅显示 ' + maxWarnings + ' 条提示）'
  }
  return ordered
}

export function exportPreflight(
  project: Project,
  timeline: Timeline,
  size: Size,
  fps: number,
  selection?: [number, number],
): PreflightIssue[] {
  let clock: FrameClock, window: Window | undefined, missing: PreflightIssue[]
  try {
    clock = frameClock(fps)
    if (!timeline.clips.length || !Number.isFinite(timeline.duration) || timeline.duration <= 0)
      throw Error('没有可导出的视频')
    if (!clock.frame(timeline.duration)) throw Error('视频时长不足一帧，请延长片段或提高导出帧率')
    if (selection !== undefined) window = exportWindow(timeline.duration, fps, selection)
    missing = missingMedia(project, timeline, clock, window)
  } catch (error) {
    return [
      {
        kind: 'selection',
        blocking: true,
        message: error instanceof Error ? error.message : '请检查导出选区',
      },
    ]
  }
  const range = window ?? { fromFrame: 0, toFrame: clock.frame(timeline.duration) }
  return [...missing, ...visualWarnings(project, timeline, size, clock, range)]
}
