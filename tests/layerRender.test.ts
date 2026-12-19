import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { layerPosition } from '../src/core/layers'
import type { Asset, Project, VideoLayer } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'

const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args], { maxBuffer: 16 * 1024 * 1024 })
const colors = {
  blue: [0, 0, 255],
  red: [255, 0, 0],
  lime: [0, 255, 0],
  white: [255, 255, 255],
  yellow: [255, 255, 0],
  magenta: [255, 0, 255],
}
const layer = (track: number, values: Partial<VideoLayer> = {}): VideoLayer => ({
  track,
  x: 50,
  y: 50,
  scale: 100,
  opacity: 100,
  rotation: 0,
  ...values,
})

async function fixture(t: TestContext, width = 240, height = 160) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 多轨-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const p: Project = blank()
  const out = join(dir, 'out.mp4')
  async function add(name: string, filter: string, tone?: number) {
    const path = join(dir, name)
    const args = tone
      ? ['-f', 'lavfi', '-i', `sine=f=${tone}:r=48000:d=2`, '-c:v', 'libx264', '-c:a', 'aac']
      : ['-frames:v', '1']
    ff('-f', 'lavfi', '-i', filter, ...args, path)
    const asset = await probe(path)
    p.assets.push(asset)
    return asset
  }
  const base = await add('base.mp4', `color=blue:s=${width}x${height}:r=30:d=2`, 440)
  p.sequence = [base.id]
  function place(asset: Asset, layer?: VideoLayer, start = 0, end = 2, mediaOffset = 0) {
    p.operations.push({
      id: crypto.randomUUID(),
      kind: 'overlay',
      status: 'applied',
      assetId: asset.id,
      start,
      end,
      layer,
      mediaOffset,
    })
  }
  async function exportFrames() {
    await render(p, checkProject(p), out, { width, height }, {}, () => {}, AbortSignal.timeout(30000))
    const pixels = ff('-i', out, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
    assert.equal(pixels.length, width * height * 3 * 60)
    return (n: number, x: number, y: number, expected: keyof typeof colors | number[]) => {
      const offset = 3 * (n * width * height + y * width + x)
      const rgb = pixels.subarray(offset, offset + 3)
      const target = typeof expected === 'string' ? colors[expected] : expected
      assert.ok(
        target.every((v, i) => Math.abs(rgb[i] - v) < 15),
        `frame ${n} (${x},${y}) expected ${target}, got ${[...rgb]}`,
      )
    }
  }
  return { add, place, exportFrames, out }
}

test('four layers stack above legacy B-roll and respect source in-points, frame bounds and main audio', async (t) => {
  const { add, place, exportFrames, out } = await fixture(t)
  const shot = await add(
    'shot.mp4',
    "color=lime:s=160x80:r=30:d=2,drawbox=c=magenta:t=fill:enable='gte(t,1)'",
    1130,
  )
  const stripe = await add('stripe.png', 'color=red:s=80x160')
  const clear = await add(
    'transparent.png',
    'color=yellow:s=240x160,format=rgba,drawbox=x=0:y=0:w=120:h=160:color=red@0:t=fill:replace=1',
  )
  const marker = await add('marker.jpg', 'color=magenta:s=240x160')
  const full = await add('legacy.mp4', 'color=white:s=240x160:r=30:d=2', 1130)
  // Deliberately enqueue the upper layers first.
  place(marker, layer(4, { x: 75, y: 25, scale: 25 }), 0.433, 1.26)
  place(clear, layer(3))
  place(shot, layer(2, { scale: 50, opacity: 50 }), 0.24, 1.46, 0.75)
  place(stripe, layer(1, { x: 25 }))
  place(full, undefined, 0.2, 1.8)
  const pixel = await exportFrames()
  pixel(0, 10, 10, 'blue')
  pixel(19, 10, 10, 'white')
  pixel(19, 32, 10, 'red')
  pixel(19, 110, 10, 'white')
  pixel(7, 80, 80, 'red')
  pixel(8, 80, 80, [127, 127, 0])
  pixel(14, 80, 80, [127, 127, 0])
  pixel(15, 80, 80, [255, 0, 127])
  pixel(43, 80, 80, [255, 0, 127])
  pixel(44, 80, 80, 'red')
  pixel(12, 180, 40, 'yellow')
  pixel(13, 180, 40, 'magenta')
  pixel(37, 180, 40, 'magenta')
  pixel(38, 180, 40, 'yellow')
  const pcm = ff('-i', out, '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
  function amplitude(hz: number) {
    let cos = 0,
      sin = 0
    for (let i = 4000; i < 8000; i++) {
      const sample = pcm.readInt16LE(i * 2)
      const phase = (2 * Math.PI * hz * i) / 8000
      cos += sample * Math.cos(phase)
      sin += sample * Math.sin(phase)
    }
    return Math.hypot(cos, sin) / 2000
  }
  assert.ok(amplitude(440) > 1000)
  assert.ok(amplitude(1130) < 20)
})

test('rotation, containment and alpha are preserved on a portrait canvas', async (t) => {
  const { add, place, exportFrames } = await fixture(t, 120, 240)
  const halves = await add('wide.png', 'color=lime:s=160x80,drawbox=x=0:y=0:w=80:h=80:color=red:t=fill')
  const ghost = await add('alpha.webp', 'color=red@0.5:s=120x240,format=rgba')
  place(halves, layer(1, { scale: 150, rotation: 90 }), 0, 0.5)
  place(halves, layer(1, { scale: 150, rotation: -90 }), 0.5, 1)
  place(halves, layer(1, { rotation: 45 }), 1, 1.5)
  place(ghost, layer(1, { opacity: 50 }), 1.5, 2)
  place(halves, layer(2, { opacity: 0 }))
  const pixel = await exportFrames()
  pixel(5, 60, 20, 'blue')
  pixel(5, 60, 40, 'red')
  pixel(5, 60, 190, 'lime')
  pixel(5, 10, 80, 'blue')
  pixel(15, 60, 40, 'lime')
  pixel(15, 60, 190, 'red')
  pixel(35, 22, 82, 'red')
  pixel(35, 98, 158, 'lime')
  pixel(35, 22, 158, 'blue')
  pixel(52, 60, 120, [64, 0, 191])
})

test('an on-grid 30fps layer neither skips nor repeats frames after a trim', async (t) => {
  const { add, place, exportFrames } = await fixture(t)
  const alternating = await add(
    'alternating.mp4',
    "color=lime:s=240x160:r=30:d=2,drawbox=c=red:t=fill:enable='mod(n,2)'",
    800,
  )
  place(alternating, layer(1), 0.1, 1.1, 0.2)
  const pixel = await exportFrames()
  pixel(2, 120, 80, 'blue')
  for (let n = 3; n < 33; n++) pixel(n, 120, 80, (n - 3) % 2 ? 'red' : 'lime')
  pixel(33, 120, 80, 'blue')
})

test('trimmed position keys interpolate on the media clock and hold both endpoints', async (t) => {
  const { add, place, exportFrames } = await fixture(t)
  const marker = await add('marker.png', 'color=red:s=240x160')
  const path = layer(1, {
    x: 100,
    y: 0,
    scale: 10,
    keys: [
      { time: 0.8, x: 10, y: 20 },
      { time: 1.4, x: 90, y: 80 },
      { time: 2, x: 10, y: 80 },
    ],
  })
  const start = 0.215,
    offset = 0.615
  place(marker, path, start, 1.84, offset)
  const pixel = await exportFrames()
  pixel(6, 24, 32, 'blue')
  pixel(7, 24, 32, 'red')
  pixel(21, 120, 80, 'red')
  pixel(21, 24, 32, 'blue')
  pixel(30, 216, 128, 'red')
  pixel(39, 120, 128, 'red')
  pixel(55, 24, 128, 'red')
  pixel(56, 24, 128, 'blue')
  for (let n = 7; n < 56; n++) {
    const expected = layerPosition(path, n / 30 - start + offset)
    const x = Math.round(expected.x * 2.4)
    const y = Math.round(expected.y * 1.6)
    pixel(n, x, y, 'red')
    pixel(n, x - 18, y, 'blue')
    pixel(n, x, y + 14, 'blue')
  }
})

test('one key overrides placement and a full 16-key path can reverse direction on every segment', async (t) => {
  const { add, place, exportFrames } = await fixture(t)
  const dot = await add('dot.png', 'color=lime:s=240x160')
  const keys = Array.from({ length: 16 }, (_, i) => ({
    time: i / 15,
    x: i % 2 ? 75 : 25,
    y: i % 2 ? 25 : 75,
  }))
  place(dot, layer(1, { scale: 10, keys }), 0, 1)
  place(dot, layer(1, { scale: 10, keys: [{ time: 2, x: 0, y: 100 }] }), 1, 2)
  const pixel = await exportFrames()
  for (let n = 0; n < 30; n++) {
    if (n % 2) pixel(n, 120, 80, 'lime')
    else pixel(n, n % 4 ? 180 : 60, n % 4 ? 40 : 120, 'lime')
  }
  pixel(30, 4, 156, 'lime')
  pixel(59, 120, 80, 'blue')
})
