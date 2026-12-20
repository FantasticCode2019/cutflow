import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gradeScopes, scopePoint } from '../src/core/gradeScopes'

test('luma waveform preserves horizontal order, density and black/white boundaries', () => {
  const frame = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 128, 128, 128, 255]),
  }
  const { wave, vector, min, max } = gradeScopes(frame)!
  assert.deepEqual([min, max], [0, 100])
  assert.equal(wave.counts[1], 1)
  assert.equal(wave.counts[(wave.height - 1) * 2], 2)
  assert.equal(wave.counts[Math.floor(wave.height / 2) * 2 + 1], 1)
  assert.equal(vector.counts[Math.floor(vector.counts.length / 2)], 4)
})

test('Rec. 709 vector targets fit the circle with blue at the right and red above centre', () => {
  for (const r of [0, 255])
    for (const g of [0, 255])
      for (const b of [0, 255]) {
        const { x, y } = scopePoint(r, g, b)
        const opposite = scopePoint(255 - r, 255 - g, 255 - b)
        assert.ok(Math.hypot(x - 0.5, y - 0.5) <= 0.5)
        assert.ok(Math.abs(1 - x - opposite.x) < 1e-9 && Math.abs(1 - y - opposite.y) < 1e-9)
      }
  const red = scopePoint(255, 0, 0)
  assert.ok(red.y < 0.1 && red.x < 0.5)
  assert.ok(scopePoint(0, 0, 255).x > 0.9)
  const frame = { width: 2, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0]) }
  const stats = gradeScopes(frame)!
  assert.deepEqual([stats.min, stats.max], [21, 21])
  assert.equal(
    stats.vector.counts.reduce((a, b) => a + b),
    1,
  )
  frame.data.fill(0)
  assert.equal(gradeScopes(frame), undefined)
})
