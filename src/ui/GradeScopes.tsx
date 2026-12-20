import { useLayoutEffect, useMemo, useRef } from 'react'
import { gradeScopes, scopePoint } from '../core/gradeScopes'
import './gradeControls.css'

type Readings = ReturnType<typeof gradeScopes>
type Bins = NonNullable<Readings>['wave']
type Context = CanvasRenderingContext2D
const targets = [
  ['R', 255, 0, 0, '#ff7979'],
  ['Y', 255, 255, 0, '#ffe267'],
  ['G', 0, 255, 0, '#66df95'],
  ['C', 0, 255, 255, '#72ebff'],
  ['B', 0, 0, 255, '#80a8ff'],
  ['M', 255, 0, 255, '#f78ade'],
] as const

// Paint a single density map per scope instead of issuing a draw for every
// source pixel. Log density keeps outliers visible next to flat backgrounds.
function mapDensity(bins: Bins, canvas: HTMLCanvasElement) {
  const { width, height, counts } = bins
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const c = canvas.getContext('2d')!
  const pixels = c.createImageData(width, height)
  for (let i = 0; i < counts.length; i++) {
    if (!counts[i]) continue
    const density = Math.min(1, Math.log2(1 + counts[i]) / 5)
    pixels.data[4 * i] = 73 + density * 180
    pixels.data[4 * i + 1] = 242
    pixels.data[4 * i + 2] = 184 + density * 54
    pixels.data[4 * i + 3] = 78 + density * 177
  }
  c.putImageData(pixels, 0, 0)
  return canvas
}

function line(c: Context, ax: number, ay: number, bx: number, by: number) {
  c.beginPath()
  c.moveTo(ax, ay)
  c.lineTo(bx, by)
  c.stroke()
}

function waveform(c: Context, w: number, h: number, trace?: HTMLCanvasElement) {
  const left = 26,
    top = 8,
    width = w - left - 6,
    height = h - top * 2
  if (width < 1 || height < 1) return
  c.fillStyle = '#afb2ba'
  c.textAlign = 'right'
  for (let i = 0; i <= 4; i++) {
    const y = top + (height * i) / 4
    c.fillText(String(100 - i * 25), left - 5, y)
    c.strokeStyle = i === 0 || i === 4 ? '#535761' : '#33353a'
    line(c, left, y, left + width, y)
  }
  c.strokeStyle = '#262930'
  for (let i = 1; i < 4; i++) line(c, left + (width * i) / 4, top, left + (width * i) / 4, top + height)
  if (trace) c.drawImage(trace, left, top, width, height)
}

function vectorscope(c: Context, w: number, h: number, trace?: HTMLCanvasElement) {
  const r = Math.min(w, h) / 2 - 10
  if (r < 1) return
  c.translate(w / 2, h / 2)
  c.strokeStyle = '#41444d'
  for (const radius of [r * 0.5, r]) {
    c.beginPath()
    c.arc(0, 0, radius, 0, Math.PI * 2)
    c.stroke()
  }
  line(c, -r, 0, r, 0)
  line(c, 0, -r, 0, r)
  if (trace) c.drawImage(trace, -r, -r, r * 2, r * 2)
  c.strokeStyle = '#f7be7b'
  c.setLineDash([2, 2])
  const angle = (123 * Math.PI) / 180
  line(c, 0, 0, Math.cos(angle) * r, -Math.sin(angle) * r)
  c.setLineDash([])
  for (const [name, red, green, blue, color] of targets) {
    const t = scopePoint(red, green, blue)
    const x = (t.x - 0.5) * 2 * r,
      y = (t.y - 0.5) * 2 * r
    c.fillStyle = c.strokeStyle = color
    // Targets correspond to 75% bars. Place the letters outside the ring.
    c.strokeRect(x * 0.75 - 2.5, y * 0.75 - 2.5, 5, 5)
    const scale = (r + 6) / Math.hypot(x, y)
    c.fillText(name, x * scale, y * scale)
  }
}

function Scope({ label, bins, plot }: { label: string; bins?: Bins; plot: typeof waveform }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const buffer = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!
    const c = canvas.getContext('2d')
    if (!c) return
    const trace = bins && mapDensity(bins, (buffer.current ??= document.createElement('canvas')))
    function draw() {
      const { width, height } = canvas.getBoundingClientRect()
      if (!width || !height || !c) return
      const dpr = window.devicePixelRatio
      const w = Math.round(width * dpr),
        h = Math.round(height * dpr)
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      c.setTransform(dpr, 0, 0, dpr, 0, 0)
      c.clearRect(0, 0, width, height)
      c.font = '10px ui-monospace, monospace'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      plot(c, width, height, trace)
    }
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [bins, plot])
  return (
    <div className="grade-plot">
      <canvas ref={ref} role="img" aria-label={label} />
      {!bins && <span>等待取样</span>}
    </div>
  )
}

export function GradeScopes({ image }: { image: ImageData | undefined }) {
  const readings = useMemo(() => image && gradeScopes(image), [image])
  return (
    <div className="grade-scopes" data-ready={!!readings}>
      <div>
        <div className="grade-scope-title">
          亮度波形<small>{readings ? readings.min + '–' + readings.max + '%' : '0–100%'}</small>
        </div>
        <Scope label="亮度波形" bins={readings?.wave} plot={waveform} />
      </div>
      <div>
        <div className="grade-scope-title">
          矢量示波<small className="grade-skin">肤色参考</small>
        </div>
        <Scope label="矢量示波" bins={readings?.vector} plot={vectorscope} />
      </div>
    </div>
  )
}
