export const gradeLevels = 33
export type Grade = Record<string, number>
type Channel = 'master' | 'red' | 'green' | 'blue'
type RGB = [number, number, number]
type Field = { label: string; min: number; max: number; initial: number; step: number }
const field = (label: string, initial = 0, min = -100, max = 100): Field => ({
  label,
  initial,
  min,
  max,
  step: 1,
})

const bands = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta']
export const gradeFields: Record<string, Field> = {
  temperature: field('色温'),
  tint: field('色偏'),
  mix: field('强度', 100, 0),
}
for (const [key, name] of Object.entries({ master: '主', red: '红', green: '绿', blue: '蓝' }))
  for (const x of [25, 50, 75]) gradeFields[key + x] = field(name + '曲线 ' + x + '%', x, 0)
for (const [i, key] of bands.entries()) {
  const name = ['红色', '黄色', '绿色', '青色', '蓝色', '洋红'][i]
  gradeFields[key + 'Hue'] = field(name + '色相', 0, -60, 60)
  gradeFields[key + 'Sat'] = field(name + '饱和度')
  gradeFields[key + 'Light'] = field(name + '明度')
}

const neutral = Object.fromEntries(Object.entries(gradeFields).map(([key, f]) => [key, f.initial]))
export const defaultGrade = (): Grade => ({ ...neutral })

export function readGrade(params: unknown): Grade {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw Error('调色参数无效')
  const grade = defaultGrade()
  for (const [key, value] of Object.entries(params)) {
    if (!Object.hasOwn(gradeFields, key)) throw Error('未知的调色参数 ' + key)
    const f = gradeFields[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < f.min || value > f.max)
      throw Error('请检查' + f.label)
    grade[key] = value
  }
  return grade
}

const clamp = (n: number) => Math.max(0, Math.min(1, n))
const identity = (x: number) => x

// Shape-preserving Hermite interpolation with uniformly spaced knots.
// Flat sections and turning points have a zero slope, so steep edits never
// introduce an extra peak between the control points.
function curve(g: Grade, channel: Channel) {
  const y = [0, g[channel + 25] / 100, g[channel + 50] / 100, g[channel + 75] / 100, 1]
  if (y[1] === 0.25 && y[2] === 0.5 && y[3] === 0.75) return identity
  const d = y.slice(1).map((v, i) => v - y[i])
  const middle = (a: number, b: number) => (a * b <= 0 ? 0 : (2 * a * b) / (a + b))
  const edge = (a: number, b: number) => Math.max(0, Math.min(3 * a, (3 * a - b) / 2))
  const m = [edge(d[0], d[1]), middle(d[0], d[1]), middle(d[1], d[2]), middle(d[2], d[3]), edge(d[3], d[2])]
  return (x: number) => {
    const i = Math.min(3, Math.floor(x * 4))
    const t = x * 4 - i
    const u = 1 - t
    return y[i] + t * t * (3 - 2 * t) * d[i] + u * t * (u * m[i] - t * m[i + 1])
  }
}

export function gradeCurve(grade: Grade, channel: Channel, input: number) {
  return 100 * curve(grade, channel)(clamp(input / 100))
}

// Interpolate between adjacent hue centres, including magenta back to red.
// Modulate lightness by chroma so even the strongest adjustment is continuous
// into grey, white and black. A grey pixel has no meaningful hue.
function hsl(g: Grade) {
  const adjustments = bands.map((key) => ({
    hue: g[key + 'Hue'] / 60,
    sat: g[key + 'Sat'] / 100,
    light: g[key + 'Light'] / 100,
  }))
  if (adjustments.every((a) => !a.hue && !a.sat && !a.light)) return
  return (rgb: RGB) => {
    const [r, green, b] = rgb
    const high = Math.max(r, green, b)
    const low = Math.min(r, green, b)
    const c = high - low
    if (c < 1e-9) return
    let h = high === r ? (green - b) / c : high === green ? 2 + (b - r) / c : 4 + (r - green) / c
    if (h < 0) h += 6
    const i = Math.floor(h)
    const a = adjustments[i % 6],
      z = adjustments[(i + 1) % 6]
    const t = h - i
    const w = t * t * (3 - 2 * t)
    h += a.hue + w * (z.hue - a.hue)
    const l = (high + low) / 2
    const s = clamp((c / (1 - Math.abs(2 * l - 1))) * (1 + a.sat + w * (z.sat - a.sat)))
    const level = l + (c * (a.light + w * (z.light - a.light))) / 2
    const half = s * Math.min(level, 1 - level)
    for (let j = 0; j < 3; j++) {
      const k = (h + 6 - 2 * j) % 6
      rgb[j] = level + half * Math.max(-1, Math.min(1, 2 * Math.abs(k - 3) - 3))
    }
  }
}

// Both the RGB frame sampler and the exported 3D LUT operate on full-range
// display RGB (0..255). Compile the curves once per parameter change.
export function compileGrade(grade: Grade) {
  const g = readGrade(grade)
  const mix = g.mix / 100
  const temp = g.temperature / 100,
    tint = g.tint / 100
  const master = curve(g, 'master')
  const channel = (name: Channel, gain: number) => {
    const f = curve(g, name)
    return (value: number) => {
      const x = clamp(value / 255)
      // Taper white balance at the endpoints to preserve black and white.
      return f(master(x + 4 * x * (1 - x) * gain))
    }
  }
  const red = channel('red', 0.16 * temp + 0.08 * tint)
  const green = channel('green', -0.16 * tint)
  const blue = channel('blue', -0.16 * temp + 0.08 * tint)
  const balance = hsl(g)
  const blend = (source: number, value: number) => source + (255 * clamp(value) - source) * mix
  return (r: number, g: number, b: number): RGB => {
    const rgb: RGB = [red(r), green(g), blue(b)]
    balance?.(rgb)
    return [blend(r, rgb[0]), blend(g, rgb[1]), blend(b, rgb[2])]
  }
}

export function gradeRGB(grade: Grade, r: number, g: number, b: number) {
  return compileGrade(grade)(r, g, b)
}
