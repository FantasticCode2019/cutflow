import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from '../src/core/document'
import { nearbyPlan, nearbyRange, refreshBands } from '../src/core/nearby'
import { compile } from '../src/core/timeline'
import type { Project } from '../src/core/types'

const p: Project = {
  ...blank(),
  assets: [
    {
      id: 'a',
      kind: 'video',
      path: '/a',
      name: 'a',
      width: 640,
      height: 360,
      hasAudio: true,
      fps: 30,
      duration: 10.5,
      url: '',
    },
  ],
  sequence: ['a'],
}
const t = compile(p)
test('the final edit frame belongs to a bounded grid cell even on a four-second cut', () => {
  assert.deepEqual(nearbyRange(t, 0), [0, 4])
  assert.deepEqual(nearbyRange(t, 3.99999), [0, 4])
  assert.deepEqual(nearbyRange(t, 4), [4, 8])
  assert.deepEqual(nearbyRange(t, 8.2), [8, 10.5])
  assert.deepEqual(nearbyRange(t, 10.5), [8, 10.5])
  assert.deepEqual(nearbyRange({ ...t, duration: 8 }, 8), [4, 8])
  assert.equal(nearbyRange(compile(blank()), 0), undefined)
})
test('ready marks survive unrelated edits and are invalidated on local changes or reframing', () => {
  const cached = [nearbyPlan(p, t, 0)!, nearbyPlan(p, t, 7)!]
  const edit = compile({
    ...p,
    operations: [{ id: 'c', kind: 'caption', text: '变化', start: 5, end: 6, status: 'applied' }],
  })
  assert.deepEqual(refreshBands(cached, p, edit), [cached[0]])
  assert.deepEqual(refreshBands(cached, { ...p, ratio: '9:16' }, t), [])
  assert.deepEqual(refreshBands(cached, { ...p, assets: [{ ...p.assets[0], offline: true }] }, t), [])
})
test('warming skips jobs that expand to a continuous render, preserving foreground preview', () => {
  assert.equal(nearbyPlan(p, { ...t, fps: 29.97 }, 4), undefined)
  const long = compile({
    ...p,
    operations: [
      {
        id: 'vol',
        kind: 'effect',
        effect: 'loudness',
        params: { lufs: -16, tp: -1 },
        status: 'applied',
        start: 0,
        end: t.duration,
      },
    ],
  })
  assert.equal(nearbyPlan(p, long, 7), undefined)
})
