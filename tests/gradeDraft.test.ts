import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileGrade, defaultGrade, readGrade } from '../src/core/grade'
import { prepareDraft } from '../src/core/gradeDraft'

const settings = readGrade({
  temperature: 37,
  tint: -12,
  master25: 19,
  master75: 83,
  red50: 53,
  green25: 29,
  blue75: 69,
  redHue: 21,
  redSat: 18,
  redLight: -14,
  yellowHue: -13,
  yellowSat: -22,
  greenLight: 35,
  cyanHue: 14,
  cyanSat: 16,
  blueHue: -22,
  blueLight: -18,
  magentaSat: 27,
  magentaHue: -5,
})

test('neutral and zero-mix draft previews reproduce all 256 input levels exactly', () => {
  const ramp = new Uint8ClampedArray(256 * 4)
  for (let i = 0; i < 256; i++) ramp.set([i, 255 - i, (i * 53) % 256, i], i * 4)
  const original = ramp.slice()
  assert.deepEqual(prepareDraft(ramp)(defaultGrade()), original)
  assert.deepEqual(prepareDraft(ramp)({ ...settings, mix: 0 }), original)
  assert.deepEqual(ramp, original)
})

test('six hue centres, black and white match direct grading within byte rounding at LUT corners', () => {
  const card = [
    [0, 0, 0, 0],
    [255, 0, 0, 1],
    [255, 255, 0, 20],
    [0, 255, 0, 64],
    [0, 255, 255, 127],
    [0, 0, 255, 128],
    [255, 0, 255, 254],
    [255, 255, 255, 255],
  ]
  const reference = compileGrade(settings)
  const result = prepareDraft(new Uint8ClampedArray(card.flat()))(settings)
  for (const [i, [r, g, b, alpha]] of card.entries()) {
    const rgb = reference(r, g, b)
    // A float32 vertex can round a half-level to either adjacent byte.
    for (let c = 0; c < 3; c++) assert(Math.abs(result[4 * i + c] - rgb[c]) <= 0.50001)
    assert.equal(result[4 * i + 3], alpha)
  }
})

test('successive slider updates interpolate strength without changing earlier previews or source pixels', () => {
  const data = new Uint8ClampedArray([8, 112, 99, 27, 127, 221, 87, 253, 255, 95, 74, 48, 13, 3])
  const original = data.slice()
  const source = data.subarray(1, 13)
  const draw = prepareDraft(source)
  const full = draw(settings)
  const saved = full.slice()
  const partial = draw({ ...settings, mix: 35 })
  assert.notDeepEqual(full, source)
  for (let i = 0; i < source.length; i++) {
    if (i % 4 === 3) assert.equal(partial[i], source[i])
    else assert(Math.abs(partial[i] - (source[i] * 0.65 + saved[i] * 0.35)) <= 1)
  }
  assert.deepEqual(draw(defaultGrade()), source)
  assert.deepEqual(draw(settings), saved)
  assert.deepEqual(full, saved)
  assert.deepEqual(data, original)
})

test('off-grid RGB samples stay close to direct curve and HSL evaluation while retaining every alpha byte', () => {
  // Fixed seed for repeatable sampling of the interior of the LUT cells.
  let state = 0x4a11
  const source = Uint8ClampedArray.from({ length: 4096 * 4 }, () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state >>> 24
  })
  const original = source.slice()
  const result = prepareDraft(source)(settings)
  const sample = compileGrade(settings)
  const errors: number[] = []
  assert.equal(result.length, original.length)
  for (let i = 0; i < source.length; i += 4) {
    const rgb = sample(original[i], original[i + 1], original[i + 2])
    for (let c = 0; c < 3; c++) errors.push(Math.abs(result[i + c] - rgb[c]))
    assert.equal(result[i + 3], original[i + 3])
  }
  errors.sort((a, b) => a - b)
  const mean = errors.reduce((a, b) => a + b, 0) / errors.length
  assert(mean < 0.5, 'mean channel error ' + mean)
  assert(errors[Math.floor(errors.length * 0.99)] < 3)
  assert(errors.at(-1)! < 6, 'peak channel error ' + errors.at(-1))
  assert.deepEqual(source, original)
})
