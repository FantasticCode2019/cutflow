import { compileGrade, defaultGrade, type Grade } from './grade'

/** Display RGB in RGBA byte order, as returned by the grade frame sampler. */
export type GradeImage = {
  width: number
  height: number
  data: Uint8ClampedArray | Uint8Array
}

function bounded(value: number, limit: number) {
  return Math.max(-limit, Math.min(limit, value))
}

function sample({ data, width, height }: GradeImage) {
  if (
    !Number.isSafeInteger(width) ||
    width < 1 ||
    !Number.isSafeInteger(height) ||
    height < 1 ||
    !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
    data.length !== width * height * 4
  )
    throw Error('调色取样帧格式无效，请重新取样')

  // A fixed grid bounds work for high resolutions. Odd counts help avoid
  // sampling a single phase of a repeating texture at common video sizes.
  const axis = (size: number, limit: number, stride: number) => {
    const count = Math.min(size, limit)
    return Array.from({ length: count }, (_, i) => 4 * stride * Math.floor(((i + 0.5) * size) / count))
  }
  const xs = axis(width, 113, 1)
  const ys = axis(height, 109, width)
  // Remove only paired dark borders. Dropping all dark pixels would let a
  // few lights in a night shot dominate its exposure and contrast.
  function crop(lines: number[], across: number[]) {
    const black = (line: number) =>
      across.every((offset) => {
        const i = line + offset
        return data[i + 3] < 128 || Math.max(data[i], data[i + 1], data[i + 2]) <= 10
      })
    let n = 0
    while (n < lines.length / 2 && black(lines[n]) && black(lines[lines.length - 1 - n])) n++
    return lines.slice(n, lines.length - n)
  }
  const columns = crop(xs, ys)
  const rows = crop(ys, xs)
  const rgb = new Uint8Array(columns.length * rows.length * 3)
  let size = 0,
    useful = 0
  for (const y of rows)
    for (const x of columns) {
      const i = x + y
      if (data[i + 3] < 128) continue
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      if (Math.max(r, g, b) > 10 && Math.min(r, g, b) < 245) useful++
      rgb[size++] = r
      rgb[size++] = g
      rgb[size++] = b
    }
  if (useful < xs.length * ys.length * 0.01) throw Error('画面缺少可用的明暗信息，请换一帧取样')
  return rgb.subarray(0, size)
}

// Measure distributions, not corresponding pixels. The subject need not be
// in the same place or even the same size in the two camera angles.
function measure(rgb: Uint8Array, transform?: ReturnType<typeof compileGrade>) {
  const count = rgb.length / 3
  const luma = new Uint32Array(256)
  let warm = 0,
    tint = 0,
    neutral = 0,
    saturation = 0,
    weight = 0
  for (let i = 0; i < rgb.length; i += 3) {
    const r = rgb[i],
      g = rgb[i + 1],
      b = rgb[i + 2]
    const [red, green, blue] = transform ? transform(r, g, b) : [r, g, b]
    const level = 0.2126 * red + 0.7152 * green + 0.0722 * blue
    luma[Math.round(level)]++

    // Prefer near-neutral midtones for balance. A saturated costume or
    // patch of sky should have little say in the illuminant estimate.
    const high = Math.max(red, green, blue),
      low = Math.min(red, green, blue)
    const chroma = high - low
    const mid = 4 * (level / 255) * (1 - level / 255)
    const w = mid / (1 + (chroma / 56) ** 2)
    warm += w * (red - blue)
    tint += w * ((red + blue) / 2 - green)
    neutral += w
    saturation += (mid * mid * chroma) / Math.max(1, 255 - Math.abs(high + low - 255))
    weight += mid * mid
  }
  function percentile(fraction: number) {
    let left = count * fraction
    for (let i = 0; i < luma.length; i++) {
      left -= luma[i]
      if (left <= 0) return i
    }
    return 255
  }
  const dark = percentile(0.1),
    bright = percentile(0.9)
  let sum = 0
  for (let i = 0; i < luma.length; i++) sum += luma[i] * Math.max(dark, Math.min(bright, i))
  return {
    center: sum / count,
    spread: bright - dark,
    saturation: saturation / weight,
    warm: warm / neutral,
    tint: tint / neutral,
    confidence: Math.min(1, (2 * neutral) / count),
  }
}

/** A restrained, editable starting point. Keep the original black and white
 * endpoints, all hue angles, and the user's source pixels intact. */
export function matchGrade(target: GradeImage, reference: GradeImage): Grade {
  const samples = sample(target)
  const src = measure(samples)
  const ref = measure(sample(reference))
  const grade = defaultGrade()
  const detail = Math.min(1, Math.min(src.spread, ref.spread) / 80)
  const strength = 0.5 + 0.35 * detail
  const trust = strength * Math.min(src.confidence, ref.confidence)
  // At middle grey a full temperature sweep from neutral changes R-B by
  // 0.32, and positive tint changes (R+B)/2-G by 0.24 in display RGB.
  grade.temperature = Math.round(bounded((trust * (ref.warm - src.warm) * 100) / (255 * 0.32), 55)) || 0
  grade.tint = Math.round(bounded((trust * (ref.tint - src.tint) * 100) / (255 * 0.24), 40)) || 0

  // Re-measure after each stage using the same transform as the export.
  // Fitting contrast on a nearly flat frame would amplify compression noise.
  const balanced = grade.temperature || grade.tint ? measure(samples, compileGrade(grade)) : src
  const slope = detail * bounded((ref.spread - balanced.spread) / (balanced.spread + 24), 0.35)
  for (const x of [25, 50, 75]) {
    const delta = ref.center - balanced.center + ((255 * x) / 100 - balanced.center) * slope
    const taper = (4 * x * (100 - x)) / 10000
    grade['master' + x] = x + Math.round(bounded((strength * delta * 100) / 255, 18) * taper)
  }
  const toned = measure(samples, compileGrade(grade))
  const adjustment = bounded(
    (strength * 100 * (ref.saturation - toned.saturation)) / (toned.saturation + 0.1),
    22,
  )
  // Red and yellow overlap skin tones. Apply a smaller change in these
  // bands and leave the hue controls free for shot-specific adjustments.
  for (const band of ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta']) {
    grade[band + 'Sat'] = Math.round(band === 'red' || band === 'yellow' ? adjustment / 2 : adjustment) || 0
  }
  return grade
}
