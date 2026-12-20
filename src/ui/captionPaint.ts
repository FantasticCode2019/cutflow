import type { Cue } from '../core/types'
import type { CaptionStyle } from '../core/captionStyle'

const fonts = {
  sans: '"PingFang SC","Microsoft YaHei",sans-serif',
  serif: '"Songti SC","SimSun",Georgia,serif',
  mono: 'Menlo,Consolas,"PingFang SC",monospace',
}
const words = new Intl.Segmenter('zh', { granularity: 'word' })
const glyphs = new Intl.Segmenter('zh', { granularity: 'grapheme' })

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number) {
  const measure = (s: string) => ctx.measureText(s).width
  const lines: string[] = []
  for (const paragraph of text.split(/\r?\n/)) {
    let line = ''
    function add(value: string) {
      if (line && measure(line + value) > width) {
        lines.push(line.trimEnd())
        line = ''
      }
      if (line || value.trim()) line += value
    }
    for (const { segment } of words.segment(paragraph)) {
      if (measure(segment) <= width) add(segment)
      else for (const part of glyphs.segment(segment)) add(part.segment)
    }
    lines.push(line.trimEnd())
  }
  return lines
}

function styledCaption(
  ctx: CanvasRenderingContext2D,
  text: string,
  style: CaptionStyle,
  emphasis: boolean,
  zoom: number,
) {
  // Measure once in 1080p coordinates so 360p proofs and 4K renders use the
  // same line breaks. Fit the entire block including outline and pop overshoot.
  const unit = Math.min(ctx.canvas.width, ctx.canvas.height) / 1080
  const w = ctx.canvas.width / unit,
    h = ctx.canvas.height / unit
  const { size, strokeWidth, backgroundOpacity } = style
  const safe = style.safeArea / 100
  const peak = emphasis ? 1.05 : 1
  const maxWidth = (w * (1 - 2 * safe)) / peak
  const maxHeight = (h * (1 - 2 * safe)) / peak
  const padX = strokeWidth / 2 + (backgroundOpacity ? size * 0.38 : 0)
  const padY = strokeWidth / 2 + (backgroundOpacity ? size * 0.18 : 0)
  ctx.font = `600 ${size}px ${fonts[style.font]}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  const lines = wrap(ctx, text, maxWidth - 2 * padX)
  let width = 0,
    above = size * 0.83,
    below = size * 0.22
  const left = lines.map((line) => {
    const m = ctx.measureText(line)
    above = Math.max(above, m.actualBoundingBoxAscent)
    below = Math.max(below, m.actualBoundingBoxDescent)
    width = Math.max(
      width,
      m.width,
      m.width + 2 * m.actualBoundingBoxLeft,
      2 * m.actualBoundingBoxRight - m.width,
    )
    return -m.width / 2
  })
  const step = style.lineHeight * size
  width += 2 * padX
  const height = above + below + (lines.length - 1) * step + 2 * padY
  const scale = Math.min(1, maxWidth / (width || 1), maxHeight / height)
  function center(target: number, extent: number, canvas: number) {
    const margin = canvas * safe + (extent * scale * peak) / 2
    return Math.max(margin, Math.min(canvas - margin, (canvas * target) / 100))
  }
  const x = center(style.x, width, w),
    y = center(style.y, height, h)
  ctx.translate(x * unit, y * unit)
  ctx.scale(unit * scale * zoom, unit * scale * zoom)
  if (backgroundOpacity) {
    ctx.fillStyle = style.backgroundColor
    ctx.globalAlpha = backgroundOpacity / 100
    ctx.beginPath()
    ctx.roundRect(-width / 2, -height / 2, width, height, size * 0.16)
    ctx.fill()
    ctx.globalAlpha = 1
  }
  ctx.fillStyle = style.color
  ctx.lineJoin = 'round'
  ctx.lineWidth = strokeWidth
  ctx.strokeStyle = style.strokeColor
  lines.forEach((line, index) => {
    const baseline = -height / 2 + padY + above + step * index
    if (strokeWidth) ctx.strokeText(line, left[index], baseline)
    ctx.fillText(line, left[index], baseline)
  })
  return { x: (100 * x) / w, y: (100 * y) / h }
}

// Use the same rasterizer at preview and export time, independent of FFmpeg's font support.
export function paint(
  canvas: HTMLCanvasElement,
  text: string,
  emphasis = false,
  frame = 9,
  style?: CaptionStyle,
) {
  const ctx = canvas.getContext('2d')!,
    w = canvas.width,
    h = canvas.height
  ctx.clearRect(0, 0, w, h)
  if (!text) return
  ctx.save()
  // A short ease-out with restrained overshoot. Export uses the same samples.
  const amount = emphasis ? Math.max(0, 1 - frame / 9) : 0
  const zoom = 1 + 0.64 * amount ** 2 - 0.9 * amount ** 3
  if (style) {
    const center = styledCaption(ctx, text, style, emphasis, zoom)
    ctx.restore()
    return center
  }
  // Preserve the original baselines and wrapping of unstyled projects.
  if (emphasis) {
    ctx.translate(w / 2, h / 2)
    ctx.scale(zoom, zoom)
    ctx.translate(-w / 2, -h / 2)
  }
  const size = Math.round(Math.min(w, h) * (emphasis ? 0.083 : 0.059))
  ctx.font = `600 ${size}px "PingFang SC","Microsoft YaHei",sans-serif`
  ctx.textAlign = 'center'
  ctx.lineJoin = 'round'
  ctx.lineWidth = size * 0.12
  ctx.strokeStyle = 'rgba(0,0,0,.8)'
  ctx.fillStyle = emphasis ? '#d0faa5' : 'white'
  const lines: string[] = []
  let line = ''
  for (const char of text) {
    if (char === '\n' || ctx.measureText(line + char).width > w * 0.88) {
      lines.push(line)
      line = ''
    }
    if (char !== '\n') line += char
  }
  lines.push(line)
  lines.forEach((value, i) => {
    const y = emphasis
      ? h / 2 + size * 0.34 + (i - (lines.length - 1) / 2) * size * 1.22
      : h * 0.895 - (lines.length - i - 1) * size * 1.35
    ctx.strokeText(value, w / 2, y)
    ctx.fillText(value, w / 2, y)
  })
  ctx.restore()
  return { x: 50, y: emphasis ? 50 : 89.5 - (100 * size * (0.34 + (lines.length - 1) * 0.675)) / h }
}

export async function paintCaptions(
  captions: Cue[],
  canvas: HTMLCanvasElement,
  encodePng: (canvas: HTMLCanvasElement) => Promise<string>,
  signal?: AbortSignal,
  range?: [number, number],
) {
  // Encode one distinct cue at a time to bound the number of full-size
  // canvases in memory and let the UI process cancel and repaint events.
  const byLook = new Map<string, string>()
  const images: Record<string, string> = Object.create(null)
  for (const cue of captions) {
    if (range && (cue.end <= range[0] || cue.start >= range[1])) continue
    for (let frame = cue.emphasis ? 0 : 9; frame <= 9; frame++) {
      const key = JSON.stringify([frame, cue.emphasis, cue.captionStyle, cue.text])
      let png = byLook.get(key)
      if (!png) {
        paint(canvas, cue.text, cue.emphasis, frame, cue.captionStyle)
        png = await encodePng(canvas)
        byLook.set(key, png)
        signal?.throwIfAborted()
      }
      images[frame === 9 ? cue.id : cue.id + '@' + frame] = png
    }
  }
  return images
}
