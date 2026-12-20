import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileGrade, defaultGrade, gradeRGB, readGrade } from '../src/core/grade'
import { matchGrade, type GradeImage } from '../src/core/gradeMatch'

type RGB = [number, number, number]
const gray = (n: number): RGB => [n, n, n]
function frame(pixel: (x: number, y: number) => RGB, width = 96, height = 36): GradeImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set([...pixel(x, y), 255], (y * width + x) * 4)
  return { width, height, data }
}

const neutral = frame((x) => gray(80 + x))
const warm = frame((x) => [96 + x, 80 + x, 64 + x])

test('shot matching ignores matte bars, clear pixels and subject placement, and never mutates a frame', () => {
  const bars = frame((x, y) => (y < 9 || y >= 45 ? gray(6) : gray(80 + x)), 96, 54)
  const copy = new Uint8Array(bars.data)
  for (let i = 0; i < 96 * 9; i++) copy.set([255, 0, 0, 0], 4 * i)
  const padded = { ...bars, data: copy }
  const original = copy.slice()
  assert.deepEqual(matchGrade(neutral, neutral), defaultGrade())
  assert.deepEqual(
    matchGrade(
      padded,
      frame((x) => gray(175 - x)),
    ),
    defaultGrade(),
  )
  assert.deepEqual(matchGrade(padded, warm), matchGrade(neutral, warm))
  assert.deepEqual(copy, original)
})

test('dim night scenes retain the shadows between sparse lights when matching a lighter shot', () => {
  const night = (background: number) => frame((x, y) => gray((x + y) % 7 === 0 ? 136 : background))
  const output = compileGrade(matchGrade(night(7), night(14)))
  assert(output(...gray(7))[0] > 7)
  assert(Math.abs(output(...gray(136))[0] - 136) < 3)
})

test('brightness and contrast approach the reference without lifting black, crushing white or reversing tones', () => {
  const dark = frame((x) => gray(36 + x))
  const bright = frame((x) => gray(124 + x))
  for (const [target, reference, start, end] of [
    [bright, dark, 172, 84],
    [dark, bright, 84, 172],
  ] as const) {
    const grade = matchGrade(target, reference)
    assert.deepEqual(grade, readGrade(grade))
    const output = compileGrade(grade)
    const [r, g, b] = output(...gray(start))
    assert.equal(r, g)
    assert.equal(r, b)
    assert(Math.abs(r - end) < Math.abs(start - end) * 0.75)
    assert.deepEqual(output(0, 0, 0), [0, 0, 0])
    assert.deepEqual(output(255, 255, 255), [255, 255, 255])
    for (let i = 1; i < 256; i++) assert(output(...gray(i))[0] > output(...gray(i - 1))[0])
  }
  const contrast = frame((x) => gray(32 + 2 * x))
  const expand = matchGrade(neutral, contrast)
  const compress = matchGrade(contrast, neutral)
  assert(expand.master25 < 25 && expand.master75 > 75)
  assert(compress.master25 > 25 && compress.master75 < 75)
})

test('opposite illuminants and green casts move towards the reference with editable white balance', () => {
  const cold = frame((x) => [64 + x, 80 + x, 96 + x])
  const green = frame((x) => [76 + x, 96 + x, 76 + x])
  const a = matchGrade(cold, warm)
  const b = matchGrade(warm, cold)
  const c = matchGrade(green, neutral)
  assert(a.temperature > 0 && b.temperature < 0 && c.tint > 0)
  const [r, , blue] = gradeRGB(a, 112, 128, 144)
  assert(r > blue)
  const [red, g] = gradeRGB(c, 124, 144, 124)
  assert(Math.abs(g - red) < 8)
  assert.equal(a.mix, 100)
})

test('saturation matching is limited, protects warm hues and does not invent a colour cast from a saturated subject', () => {
  const colors = (strength: number) =>
    frame((x, y) => {
      const n = 80 + x
      const channels = [n - strength, n, n + strength]
      return [channels[y % 3], channels[(y + 1) % 3], channels[(y + 2) % 3]]
    })
  const muted = colors(14),
    vivid = colors(49)
  const grade = matchGrade(muted, vivid)
  assert(grade.greenSat > grade.redSat && grade.redSat > 0)
  assert.equal(grade.yellowSat, grade.redSat)
  assert.equal(grade.redHue, 0)
  assert(matchGrade(vivid, muted).blueSat < 0)
  const flat = matchGrade(
    neutral,
    frame(() => [255, 0, 0]),
  )
  assert(Math.abs(flat.temperature) <= 12 && Math.abs(flat.tint) <= 12)
  assert(Math.abs(flat.redSat) <= 12)
})

test('rejects invalid buffers and frames without usable pixels before proposing a correction', () => {
  for (const invalid of [
    { ...neutral, width: -1 },
    { ...neutral, data: new Uint8Array(3) },
  ])
    assert.throws(() => matchGrade(invalid, warm), /帧格式/)
  const clear = frame(() => gray(128))
  clear.data.fill(0)
  for (const empty of [
    frame(() => gray(0)),
    frame(() => gray(255)),
    clear,
    frame((x, y) => gray(x === 0 && y === 0 ? 100 : 0)),
  ]) {
    assert.throws(() => matchGrade(empty, neutral), /换一帧/)
    assert.throws(() => matchGrade(neutral, empty), /换一帧/)
  }
})
