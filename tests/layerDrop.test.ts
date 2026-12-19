import assert from 'node:assert/strict'
import { test } from 'node:test'
import { layerDropPosition } from '../src/ui/LayerBlocks'

const cue = { start: 1, end: 3 }
const edge = (time: number) => ({ time, label: '切点' })

test('a layer keeps its length and grab offset at different zoom levels and both ends of the edit', () => {
  assert.equal(layerDropPosition(cue, 50, 100, 10, []).start, 1.5)
  assert.equal(layerDropPosition(cue, 50, 200, 10, []).start, 1.25)
  assert.equal(layerDropPosition(cue, -101, 100, 10, []).start, 0)
  assert.equal(layerDropPosition(cue, 900, 100, 10, []).start, 8)
  assert.equal(layerDropPosition(cue, 900, 100, 2, []).start, 0)
})

test('the nearest edge wins and holding Alt bypasses snap points', () => {
  assert.deepEqual(layerDropPosition(cue, 98, 100, 10, [edge(2)]), { start: 2, hit: edge(2) })
  const trailing = layerDropPosition(cue, 96, 100, 10, [edge(2), edge(3.95)])
  assert.ok(Math.abs(trailing.start - 1.95) < 1e-8)
  assert.deepEqual(trailing.hit, edge(3.95))
  assert.deepEqual(layerDropPosition(cue, 98, 100, 10, []), { start: 1.98 })
  assert.equal(layerDropPosition(cue, 93, 100, 10, [edge(2)]).hit, undefined)
})

test('vertical gestures ignore small horizontal drift near an adjacent cut', () => {
  for (const delta of [-3, 0, 3])
    assert.deepEqual(layerDropPosition(cue, delta, 100, 10, [edge(1.02)]), { start: 1 })
})
