import type { Cue } from '../core/types'

// Use the same rasterizer at preview and export time, independent of FFmpeg's font support.
export function paint(canvas: HTMLCanvasElement, text: string, emphasis = false, frame = 9) {
  const ctx = canvas.getContext('2d')!,
    w = canvas.width,
    h = canvas.height
  ctx.clearRect(0, 0, w, h)
  if (!text) return
  ctx.save()
  if (emphasis) {
    // A short ease-out with restrained overshoot. Export uses the same samples.
    const amount = Math.max(0, 1 - frame / 9)
    const zoom = 1 + 0.64 * amount ** 2 - 0.9 * amount ** 3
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
  const byText = new Map<string, string>()
  const images: Record<string, string> = Object.create(null)
  for (const cue of captions) {
    if (range && (cue.end <= range[0] || cue.start >= range[1])) continue
    for (let frame = cue.emphasis ? 0 : 9; frame <= 9; frame++) {
      const key = (cue.emphasis ? 'emphasis' : 'plain') + frame + ':' + cue.text
      let png = byText.get(key)
      if (!png) {
        paint(canvas, cue.text, cue.emphasis, frame)
        png = await encodePng(canvas)
        byText.set(key, png)
        signal?.throwIfAborted()
      }
      images[frame === 9 ? cue.id : cue.id + '@' + frame] = png
    }
  }
  return images
}
