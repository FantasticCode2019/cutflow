import { graphicCues, graphicLayers } from '../core/graphics'
import type { Timeline } from '../core/types'

type Context = CanvasRenderingContext2D
type Layer = ReturnType<typeof graphicLayers>[number]
const mint = '#ceffa4',
  ink = '#111620',
  panel = 'rgba(13,18,26,.86)'
const words = new Intl.Segmenter('zh', { granularity: 'word' })
const glyphs = new Intl.Segmenter('zh', { granularity: 'grapheme' })

// Motion changes transforms and color, not line breaks. Hold a small set of
// recently measured layouts for each preview/export canvas, never bitmaps.
const layouts = new WeakMap<Context, Map<string, ReturnType<typeof layout>>>()
function block(ctx: Context, text: string, size: number, maxWidth: number, maxHeight: number, weight = 700) {
  const key = [size, maxWidth, maxHeight, weight, text].join(':')
  let cache = layouts.get(ctx)
  if (!cache) {
    cache = new Map()
    layouts.set(ctx, cache)
  }
  const saved = cache.get(key)
  if (saved) return saved
  const result = layout(ctx, text, size, maxWidth, maxHeight, weight)
  if (cache.size === 32) cache.delete(cache.keys().next().value!)
  cache.set(key, result)
  return result
}

// Use the same design space for portraits, squares, landscape, and either
// export resolution. Wrap words first, then grapheme clusters for long tokens.
function layout(
  ctx: Context,
  text: string,
  size: number,
  maxWidth: number,
  maxHeight: number,
  weight: number,
) {
  const font = weight + ' ' + size + 'px "PingFang SC","Microsoft YaHei",sans-serif'
  ctx.font = font
  const measure = (v: string) => ctx.measureText(v).width
  const lines: string[] = []
  let line = ''
  const flush = () => {
    if (line.trim()) lines.push(line.trim())
    line = ''
  }
  function add(token: string) {
    if (line && measure(line + token) > maxWidth) flush()
    if (token.trim() || line) line += token
  }
  for (const paragraph of text.split(/\r?\n/)) {
    for (const { segment } of words.segment(paragraph)) {
      if (measure(segment) <= maxWidth) add(segment)
      else for (const glyph of glyphs.segment(segment)) add(glyph.segment)
    }
    flush()
  }
  const widths = lines.map(measure)
  const width = Math.max(0, ...widths)
  const leading = size * 1.26,
    height = lines.length * leading
  const scale = Math.min(1, maxHeight / (height || 1), maxWidth / (width || 1))
  function draw(
    x: number,
    y: number,
    color: string,
    outline = 0,
    align: 'left' | 'center' = 'center',
    highlight?: number,
  ) {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(scale, scale)
    ctx.font = font
    ctx.textAlign = align
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.lineWidth = outline || 1
    ctx.strokeStyle = 'rgba(0,0,0,.9)'
    let sweep = widths.reduce((a, b) => a + b, 0) * (highlight ?? 0)
    lines.forEach((value, i) => {
      const top = (i + 0.5) * leading
      if (outline) ctx.strokeText(value, 0, top)
      ctx.fillStyle = color
      ctx.fillText(value, 0, top)
      // Without word timestamps, sweep by measured line width across the cue.
      // Clip the same shaped text run, preserving emoji, joins and kerning.
      if (sweep > 0) {
        ctx.save()
        if (sweep < widths[i]) {
          ctx.beginPath()
          ctx.rect(-widths[i] / 2, top - leading / 2, sweep, leading)
          ctx.clip()
        }
        ctx.fillStyle = mint
        ctx.fillText(value, 0, top)
        ctx.restore()
        sweep -= widths[i]
      }
    })
    ctx.restore()
  }
  return { width: width * scale, height: height * scale, draw }
}

function paint(ctx: Context, w: number, h: number, layer: Layer) {
  const { style, text, enter, exit, progress, count } = layer
  const [first, ...rest] = text.split(/\r?\n/)
  const second = rest.join('\n')
  const margin = w * 0.063,
    top = h * 0.07,
    cx = w / 2,
    cy = h / 2
  const ease = 1 - (1 - enter) ** 3,
    alpha = Math.min(enter, exit)
  const pop = 1 + 1.8 * (enter - 1) ** 3 + 1.18 * (enter - 1) ** 2
  function box(x: number, y: number, width: number, height: number, color: string, radius = 0) {
    ctx.fillStyle = color
    if (!radius) ctx.fillRect(x, y, width, height)
    else {
      ctx.beginPath()
      ctx.roundRect(x, y, width, height, radius)
      ctx.fill()
    }
  }
  function zoom(x: number, y: number, amount: number) {
    ctx.translate(x, y)
    ctx.scale(amount, amount)
    ctx.translate(-x, -y)
  }
  switch (style) {
    case 'progress':
      box(0, h - 10, w, 10, panel)
      box(0, h - 10, w * progress, 10, mint)
      break
    case 'countdown': {
      const number = block(ctx, String(count), 302, w * 0.8, h * 0.7, 900)
      ctx.beginPath()
      ctx.arc(cx, cy, 225, 0, Math.PI * 2)
      ctx.fillStyle = panel
      ctx.fill()
      ctx.strokeStyle = mint
      ctx.lineWidth = 7
      ctx.stroke()
      number.draw(cx, cy - number.height / 2, mint)
      break
    }
    case 'lower-third': {
      const title = block(ctx, first, 56, w * 0.68, h * 0.24)
      const sub = block(ctx, second, 33, w * 0.68, h * 0.17, 500)
      const width = Math.max(title.width, sub.width) + 88
      const height = title.height + sub.height + (second ? 62 : 46)
      const x = margin - (margin + width) * (1 - alpha) ** 3,
        y = h * 0.82 - height
      box(x, y, width, height, panel, 13)
      box(x + 3, y + 14, 8, height - 28, mint, 4)
      title.draw(x + 44, y + 23, 'white', 0, 'left')
      sub.draw(x + 44, y + 36 + title.height, mint, 0, 'left')
      break
    }
    case 'title': {
      const title = block(ctx, first, 106, w * 0.82, h * 0.43)
      const sub = block(ctx, second, 46, w * 0.79, h * 0.25, 500)
      const y = cy - (title.height + sub.height + 74) / 2 + (1 - ease) * 35
      ctx.globalAlpha = alpha
      box(0, 0, w, h, 'rgba(9,15,21,.65)')
      title.draw(cx, y, 'white')
      box(cx - 84 * ease, y + title.height + 29, 168 * ease, 7, mint, 4)
      sub.draw(cx, y + title.height + 74, mint)
      break
    }
    case 'hook': {
      const title = block(ctx, text, 86, w * 0.84, h * 0.62, 800)
      const band = Math.max(284, title.height + 90)
      box(0, cy - band / 2, w, band, panel)
      title.draw(cx, cy - title.height / 2, 'white')
      box(0, 0, w * (1 - progress), 12, mint)
      break
    }
    case 'meme': {
      const title = block(ctx, first.toUpperCase(), 96, w * 0.86, h * 0.33, 900)
      const sub = block(ctx, second.toUpperCase(), 96, w * 0.86, h * 0.33, 900)
      ctx.globalAlpha = alpha
      title.draw(cx, top, 'white', 16)
      sub.draw(cx, h - top - sub.height, 'white', 16)
      break
    }
    case 'chapter':
    case 'sticker':
    case 'bug': {
      const bug = style === 'bug',
        chapter = style === 'chapter'
      const label = block(ctx, text, bug ? 34 : chapter ? 43 : 55, w * 0.65, h * 0.25, 800)
      const width = label.width + (bug ? 84 : 72),
        height = label.height + (bug ? 27 : 42)
      const x = chapter ? margin - 60 * (1 - ease) : w - margin - width
      const y = chapter ? h - top - height : top
      ctx.globalAlpha = alpha
      if (style === 'sticker') zoom(x + width / 2, y + height / 2, pop)
      box(x, y, width, height, bug ? panel : chapter ? mint : '#ffdc72', chapter ? 12 : height / 2)
      if (bug) box(x + 22, y + height / 2 - 8, 16, 16, mint, 8)
      label.draw(x + width / 2 + (bug ? 11 : 0), y + (height - label.height) / 2, bug ? 'white' : ink)
      break
    }
    case 'slide':
    case 'fade':
    case 'pop':
    case 'karaoke': {
      const title = block(ctx, text, 61, w * 0.82, h * 0.43, 750)
      const y = h * 0.91 - title.height + (style === 'slide' ? (1 - ease) * 108 : 0)
      if (style !== 'karaoke') ctx.globalAlpha = alpha
      if (style === 'pop') zoom(cx, y + title.height / 2, pop)
      title.draw(cx, y, 'white', 9, 'center', style === 'karaoke' ? progress : undefined)
      break
    }
  }
}

// Composite after the ordinary caption; the caller owns clearRect.
export function drawGraphics(canvas: HTMLCanvasElement, t: Timeline, time: number) {
  const layers = graphicLayers(t, time)
  if (!layers.length) return
  const ctx = canvas.getContext('2d')!
  const unit = Math.min(canvas.width, canvas.height) / 1000
  if (!unit) return
  for (const layer of layers) {
    ctx.save()
    ctx.scale(unit, unit)
    paint(ctx, canvas.width / unit, canvas.height / unit, layer)
    ctx.restore()
  }
}

export async function graphicFrames(
  t: Timeline,
  size: { width: number; height: number },
  encodePng: (canvas: HTMLCanvasElement) => Promise<string>,
  signal?: AbortSignal,
  range?: [number, number],
  surface?: HTMLCanvasElement,
): Promise<Record<string, string>> {
  signal?.throwIfAborted()
  const cues = graphicCues(t)
  if (!cues.length) return {}
  // The CLI lends its caption canvas. Only resize and release owned surfaces.
  const canvas = surface ?? document.createElement('canvas')
  const images: Record<string, string> = Object.create(null)
  if (!surface) {
    canvas.width = size.width
    canvas.height = size.height
  }
  let bytes = 0
  try {
    const ctx = canvas.getContext('2d')!
    for (const cue of cues) {
      if (range && (cue.end <= range[0] || cue.start >= range[1])) continue
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      drawGraphics(canvas, t, cue.start)
      const image = await encodePng(canvas)
      signal?.throwIfAborted()
      // PNGs travel as data URLs through one structured-clone IPC message.
      bytes += image.length
      if (bytes > 64 * 1024 * 1024) throw Error('动态图形帧过多，请分段导出或减少动效')
      images[cue.id] = image
    }
    return images
  } finally {
    if (!surface) canvas.width = canvas.height = 0
  }
}
