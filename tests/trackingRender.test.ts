import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { effectDraft } from '../src/core/effects'
import { frameClock } from '../src/core/encoding'
import { sliceTimeline } from '../src/core/proof'
import type { Project } from '../src/core/types'
import { proof } from '../src/desktop/delivery'
import { binary, probe, render } from '../src/desktop/media'

const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args], { maxBuffer: 8 * 1024 ** 2 })
const signal = () => AbortSignal.timeout(60_000)
const quiet = () => {}
const size = { width: 320, height: 180 }

async function fixture(t: TestContext, seconds = 2.4) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-mask-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'grid.mp4')
  // Both sides have high contrast. Their means differ so a shifted crop
  // cannot pass just by blurring any region and pasting it in the right place.
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=320x180:r=30:d=' +
      seconds +
      ',drawbox=x=160:y=0:w=160:h=180:c=0x808080:t=fill,drawgrid=w=8:h=8:t=2:c=white',
    '-c:v',
    'libx264',
    path,
  )
  const asset = await probe(path)
  const p: Project = { ...blank(), assets: [asset], sequence: [asset.id] }
  return { dir, p }
}

function readFrames(path: string, scale = 1, canvas = size) {
  const pixels = ff('-i', path, '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
  const width = canvas.width * scale
  const stride = width * canvas.height * scale
  return {
    count: pixels.length / stride,
    check(n: number, x: number, y: number, masked: boolean) {
      const values = []
      for (let row = y - 4; row < y + 4; row++) {
        const first = stride * n + (row * width + x - 8) * scale
        values.push(...pixels.subarray(first, first + 16 * scale))
      }
      const spread = Math.max(...values) - Math.min(...values)
      const mean = values.reduce((a, b) => a + b, 0) / values.length
      const details = JSON.stringify({ n, x, y, masked, spread, mean })
      if (masked) {
        assert(spread < 50, details)
        if (x <= canvas.width * 0.3) assert(mean < 147, details)
        if (x >= canvas.width * 0.7) assert(mean > 157, details)
      } else assert(spread > 80, details)
    },
  }
}

test('tracked mosaic clamps all corners and samples the matching region on each of 64 NTSC frames', async (t) => {
  const { dir, p } = await fixture(t)
  p.fps = 29.97
  const clock = frameClock(p.fps)
  const op = effectDraft('mosaic', p, 0.12, 2.26)
  Object.assign(op.params!, { block: 16, width: 25, height: 22 })
  const first = clock.first(op.start)
  const keys = Array.from({ length: 64 }, (_, i) => ({
    time: (first + i) / clock.fps - op.start,
    x: i % 2 ? 100 : 0,
    y: i % 4 < 2 ? 0 : 100,
  }))
  op.tracking = { keys }
  p.operations = [op]
  const path = join(dir, 'full.mp4')
  const timeline = checkProject(p)
  await render(p, timeline, path, size, {}, quiet, signal())
  const full = readFrames(path)
  assert.equal(full.count, 72)
  for (let n = 0; n < full.count; n++) {
    const k = keys[n - first]
    for (const x of [0, 100])
      for (const y of [0, 100]) {
        full.check(n, x ? 300 : 20, y ? 166 : 14, k?.x === x && k?.y === y)
      }
  }
  const window = join(dir, 'selection.mp4')
  await render(p, timeline, window, size, {}, quiet, signal(), {
    selection: [31 / clock.fps, 47 / clock.fps],
  })
  const selection = readFrames(window)
  assert.equal(selection.count, 16)
  for (let n = 0; n < selection.count; n++) {
    const k = keys[31 + n - first]
    selection.check(n, k.x ? 300 : 20, k.y ? 166 : 14, true)
  }
})

test('tracked blur interpolates on its own clock through a cut, retime and proof slice', async (t) => {
  const { dir, p } = await fixture(t)
  const op = effectDraft('blur', p, 0.2, 2.2)
  Object.assign(op.params!, { sigma: 10, width: 20, height: 28 })
  op.tracking = {
    keys: [
      { time: 0.2, x: 20, y: 25 },
      { time: 1.8, x: 80, y: 75 },
    ],
  }
  p.operations = [
    op,
    { id: 'cut', kind: 'cut', status: 'applied', start: 0.6, end: 0.8 },
    { id: 'speed', kind: 'speed', status: 'applied', start: 0.8, end: 2.4, value: 2 },
  ]
  const timeline = checkProject(p)
  const full = join(dir, 'blur.mp4')
  await render(p, timeline, full, size, {}, quiet, signal())
  const decoded = readFrames(full)
  decoded.check(5, 64, 45, false)
  decoded.check(6, 64, 45, true)
  // Output t=0.8 is source t=1.2, halfway between the two anchors.
  decoded.check(24, 160, 90, true)
  decoded.check(24, 64, 45, false)
  decoded.check(36, 256, 135, true)
  decoded.check(39, 256, 135, false)
  const proofPath = join(dir, 'slice.mp4')
  await render(p, sliceTimeline(timeline, 24, 39), proofPath, size, {}, quiet, signal(), {
    preview: { scale: 1 },
  })
  const slice = readFrames(proofPath)
  assert.equal(slice.count, 15)
  slice.check(0, 160, 90, true)
  slice.check(12, 256, 135, true)
})

test('one-frame proof across a cache seam follows the path and invalidates when only the keys change', async (t) => {
  const { dir, p } = await fixture(t, 11)
  const op = effectDraft('mosaic', p, 1, 11)
  Object.assign(op.params!, { block: 32, width: 20, height: 28 })
  op.tracking = {
    keys: [
      { time: 0, x: 20, y: 50 },
      { time: 9, x: 80, y: 50 },
    ],
  }
  p.operations = [op]
  const preview = () => proof(p, join(dir, 'proof'), {}, quiet, signal(), 'current', 720, [10, 10 + 1 / 30])
  const right = await preview()
  const frame = readFrames(right, 2)
  assert.equal(frame.count, 1)
  frame.check(0, 256, 90, true)
  frame.check(0, 64, 90, false)
  op.tracking.keys.pop()
  const left = await preview()
  assert.notEqual(left, right)
  readFrames(left, 2).check(0, 64, 90, true)
})

test('a tracked mask and a fixed mask stack in output coordinates after portrait framing', async (t) => {
  const { dir, p } = await fixture(t)
  const frame = { width: 180, height: 320 }
  p.ratio = '9:16'
  const fixed = effectDraft('blur', p, 0, 2)
  Object.assign(fixed.params!, { width: 100, height: 15, sigma: 12 })
  const moving = effectDraft('mosaic', p, 0, 2)
  Object.assign(moving.params!, { width: 30, height: 20, block: 16 })
  moving.tracking = {
    keys: [
      { time: 0, x: 25, y: 25 },
      { time: 1, x: 75, y: 75 },
    ],
  }
  p.operations = [
    { kind: 'reframe', id: 'crop', status: 'applied', start: 0, end: 2.4, reframe: { x: 50, y: 50 } },
    fixed,
    moving,
  ]
  const out = join(dir, 'portrait.mp4')
  await render(p, checkProject(p), out, frame, {}, quiet, signal())
  const decoded = readFrames(out, 1, frame)
  decoded.check(0, 45, 80, true)
  decoded.check(0, 135, 240, false)
  decoded.check(0, 45, 160, true)
  decoded.check(30, 45, 80, false)
  decoded.check(30, 135, 240, true)
  decoded.check(30, 135, 160, true)
})
