import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaults } from '../src/core/effects'
import { compileGrade, defaultGrade, gradeCurve, gradeFields, gradeRGB, readGrade } from '../src/core/grade'

test('one numeric registry supplies neutral defaults and rejects malformed or out-of-range corrections', () => {
  assert.deepEqual(defaultGrade(), defaults('grade'))
  const grade = readGrade({ temperature: 50 })
  assert.equal(grade.mix, 100)
  assert.equal(grade.red50, 50)
  grade.mix = 0
  assert.equal(defaultGrade().mix, 100)
  for (const invalid of [
    null,
    undefined,
    1,
    [],
    'lut',
    { temperature: '1' },
    { redHue: Infinity },
    { mix: NaN },
    { redLight: false },
    { constructor: 1 },
    { curve: 'file' },
  ])
    assert.throws(() => readGrade(invalid))
  for (const [key, field] of Object.entries(gradeFields)) {
    assert.equal(readGrade({ [key]: field.min })[key], field.min)
    assert.equal(readGrade({ [key]: field.max })[key], field.max)
    for (const v of [field.min - 1, field.max + 1]) assert.throws(() => readGrade({ [key]: v }))
  }
})

test('white balance preserves black and white, mix blends with the original and zero strength bypasses edits', () => {
  const source = [127.5, 127.5, 127.5] as const
  const g = readGrade({ temperature: 100 })
  const neutral = compileGrade(defaultGrade())
  for (let n = 0; n < 256; n++) assert.deepEqual(neutral(n, 255 - n, n), [n, 255 - n, n])
  const warm = compileGrade(g)
  const [r, green, b] = warm(...source)
  assert(r > 160 && green === 127.5 && b < 90)
  const tint = gradeRGB({ ...g, tint: 100, temperature: 0 }, ...source)
  assert(tint[0] > source[0] && tint[1] < source[1] && tint[2] === tint[0])
  for (const v of [0, 255]) assert.deepEqual(warm(v, v, v), [v, v, v])
  g.temperature = -100
  assert.equal(warm(...source)[0], r)
  const cold = gradeRGB(g, ...source)
  assert.deepEqual(
    gradeRGB({ ...g, mix: 50 }, ...source),
    source.map((value, i) => (value + cold[i]) / 2),
  )
  assert.deepEqual(gradeRGB({ ...g, mix: 0, blue75: 0 }, ...source), source)
})

test('shape-preserving curves pass through control points, respect plateaus and run master before channels', () => {
  const g = readGrade({ master25: 10, master50: 75, master75: 75, red25: 90, red50: 20, red75: 65 })
  for (const channel of ['master', 'red'] as const) {
    const knots = [0, g[channel + '25'], g[channel + '50'], g[channel + '75'], 100]
    for (let i = 0; i < 5; i++) assert(Math.abs(gradeCurve(g, channel, i * 25) - knots[i]) < 1e-8)
    for (let n = 0; n < 400; n++) {
      const i = Math.floor(n / 100),
        y = gradeCurve(g, channel, n / 4)
      assert(y >= Math.min(knots[i], knots[i + 1]) - 1e-8 && y <= Math.max(knots[i], knots[i + 1]) + 1e-8)
    }
  }
  assert.deepEqual(gradeRGB(g, 127.5, 127.5, 127.5), [0.65 * 255, 0.75 * 255, 0.75 * 255])
})

test('six HSL centres shift independently, wrap through red and leave neutral colours unchanged', () => {
  const bands = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta']
  const swatches: [number, number, number][] = [
    [255, 0, 0],
    [255, 255, 0],
    [0, 255, 0],
    [0, 255, 255],
    [0, 0, 255],
    [255, 0, 255],
  ]
  for (const [i, key] of bands.entries()) {
    const transform = compileGrade({ [key + 'Hue']: 60 })
    for (const [j, input] of swatches.entries())
      assert.deepEqual(transform(...input), swatches[i === j ? (i + 1) % 6 : j])
    const input = swatches[i]
    assert.deepEqual(gradeRGB({ [key + 'Sat']: -100 }, ...input), [127.5, 127.5, 127.5])
    assert.deepEqual(gradeRGB({ [key + 'Light']: 100 }, ...input), [255, 255, 255])
    assert.deepEqual(gradeRGB({ [key + 'Light']: -100 }, ...input), [0, 0, 0])
    assert.deepEqual(gradeRGB({ [key + 'Light']: 100 }, 75, 75, 75), [75, 75, 75])
  }
  // Halfway between magenta and red, a 60° change to red contributes 30°.
  assert.deepEqual(gradeRGB({ redHue: 60 }, 255, 0, 127.5), [255, 0, 0])
})
