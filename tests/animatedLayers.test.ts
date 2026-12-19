import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { frameSize } from '../src/core/bridge'
import { blank, checkProject } from '../src/core/document'
import { layerSize, layerValues } from '../src/core/layers'
import type { Asset, Project, VideoLayer } from '../src/core/types'
import { proof } from '../src/desktop/delivery'
import { binary, probe, render } from '../src/desktop/media'

const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args], { maxBuffer: 32 * 1024 * 1024 })
const size = { width: 240, height: 160 }
const base: VideoLayer = { track: 1, x: 50, y: 50, scale: 30, rotation: 0, opacity: 100 }

async function fixture(t: TestContext, duration = 3) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-animation-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const p: Project = { ...blank(), ratio: 'original' }
  async function add(name: string, stream: string) {
    const path = join(dir, name)
    ff(
      '-f',
      'lavfi',
      '-i',
      stream,
      ...(name.endsWith('.png') ? ['-frames:v', '1'] : ['-c:v', 'libx264']),
      path,
    )
    const asset = await probe(path)
    p.assets.push(asset)
    return asset
  }
  const bg = await add('bg.mp4', `color=blue:s=240x160:r=30:d=${duration}`)
  p.sequence = [bg.id]
  function place(asset: Asset, layer: VideoLayer, start = 0, end = duration, mediaOffset = 0) {
    p.operations.push({
      id: crypto.randomUUID(),
      kind: 'overlay',
      status: 'applied',
      assetId: asset.id,
      layer,
      start,
      end,
      mediaOffset,
    })
  }
  async function movie() {
    const path = join(dir, 'movie.mp4')
    await render(p, checkProject(p), path, size, {}, () => {}, AbortSignal.timeout(30000))
    return pixels(path, size, 0, duration * 30)
  }
  return { p, dir, add, place, movie }
}

function pixels(path: string, frame: typeof size, first: number, count: number) {
  const rgb = ff(
    '-i',
    path,
    '-vf',
    `trim=start_frame=${first}:end_frame=${first + count},setpts=PTS-STARTPTS`,
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  )
  assert.equal(rgb.length, frame.width * frame.height * 3 * count)
  return (n: number, x: number, y: number, expected?: number[]) => {
    const index = 3 * ((n - first) * frame.width * frame.height + Math.round(y) * frame.width + Math.round(x))
    const actual = [...rgb.subarray(index, index + 3)]
    if (expected)
      assert.ok(
        expected.every((v, i) => Math.abs(actual[i] - v) < 18),
        `frame ${n} (${x},${y}) expected ${expected} got ${actual}`,
      )
    return actual
  }
}

// Probe the centers of the red and green halves, plus the blue immediately
// outside the edges. This tests orientation as well as the alpha and size.
function marker(
  pixel: ReturnType<typeof pixels>,
  n: number,
  frame: typeof size,
  asset: Asset,
  layer: VideoLayer,
  time: number,
  alpha = 1,
  swapped = false,
) {
  const pose = layerValues(layer, time)
  const { width, height } = layerSize(asset, frame, pose.scale)
  const angle = (pose.rotation * Math.PI) / 180
  const gain = (alpha * pose.opacity) / 100
  const point = (u: number, v: number, color: number[]) => {
    const x = (frame.width * pose.x) / 100 + u * width * Math.cos(angle) - v * height * Math.sin(angle)
    const y = (frame.height * pose.y) / 100 + u * width * Math.sin(angle) + v * height * Math.cos(angle)
    pixel(n, x, y, color)
  }
  const red = [255 * gain, 0, 255 * (1 - gain)]
  const green = [0, 255 * gain, 255 * (1 - gain)]
  point(-0.25, 0, swapped ? green : red)
  point(0.25, 0, swapped ? red : green)
  point(0.39, 0.25, swapped ? red : green)
  point(-0.61, 0, [0, 0, 255])
  point(0.1, -0.71, [0, 0, 255])
}

test('animated still follows all five curves and preserves image alpha after an off-grid trim', async (t) => {
  const { add, place, movie } = await fixture(t)
  const image = await add(
    'marker.png',
    'color=lime@0.8:s=160x80,format=rgba,drawbox=x=0:y=0:w=80:h=80:color=red@0.8:t=fill:replace=1',
  )
  const a = { x: 37, y: 40, scale: 26, rotation: -75, opacity: 95 }
  const b = { x: 63, y: 60, scale: 39, rotation: 55, opacity: 40 }
  const layer: VideoLayer = {
    ...base,
    opacity: 0,
    keys: [
      { ...a, time: 0.8, easing: 'linear' },
      { ...b, time: 1.2, easing: 'ease-in' },
      { ...a, time: 1.6, easing: 'ease-out' },
      { ...b, time: 2, easing: 'ease-in-out' },
      { ...a, time: 2.4, easing: 'hold' },
      { x: 50, y: 50, time: 2.8 },
      { ...b, time: 3 },
    ],
  }
  place(image, layer, 0.215, 2.87, 0.615)
  const pixel = await movie()
  pixel(6, 89, 64, [0, 0, 255])
  for (let n = 7; n < 87; n++) marker(pixel, n, size, image, layer, n / 30 + 0.4, 0.8)
  pixel(87, 151, 96, [0, 0, 255])
})

test('video animation and source frames survive a proof cache boundary, including a selection', async (t) => {
  const { p, dir, add, place } = await fixture(t, 11)
  const video = await add(
    'marker.mp4',
    "color=lime:s=160x80:r=30:d=2,drawbox=x=0:y=0:w=80:h=80:color=red:t=fill,hflip=enable='gte(n,30)'",
  )
  const layer: VideoLayer = {
    ...base,
    keys: [
      { time: 0.5, x: 40, y: 40, rotation: -90, scale: 22, opacity: 30, easing: 'ease-in-out' },
      { time: 1.5, x: 60, y: 60, rotation: 90, scale: 40 },
    ],
  }
  place(video, layer, 9.415, 10.75, 0.415)
  const frame = frameSize(p, 360)
  for (const selection of [undefined, [9.75, 10.25] as [number, number]]) {
    const path = await proof(
      p,
      join(dir, 'cache'),
      {},
      () => {},
      AbortSignal.timeout(30000),
      'current',
      720,
      selection,
      (stats) => assert.equal(stats.parts, 2),
    )
    const start = selection ? 0 : 292
    const pixel = pixels(path, frame, start, 16)
    for (let i = 0; i < 16; i++) marker(pixel, start + i, frame, video, layer, (22 + i) / 30, 1, i >= 8)
  }
})

test('independent 16-key opacity tracks multiply the existing alpha without changing a static transform', async (t) => {
  const { add, place, movie } = await fixture(t, 1)
  const red = await add('red.png', 'color=red:s=120x80')
  const green = await add('green.png', 'color=lime:s=120x80')
  const keys = Array.from({ length: 16 }, (_, i) => ({
    time: i / 15,
    x: 50,
    y: 50,
    opacity: i % 2 ? 100 : 0,
    easing: 'ease-in-out' as const,
  }))
  const lower = { ...base, keys }
  const upper = { ...base, track: 2, keys: keys.map((k) => ({ ...k, opacity: 100 - k.opacity })) }
  place(red, lower)
  place(green, upper)
  const pixel = await movie()
  for (let i = 0; i < 30; i++) {
    const a = layerValues(lower, i / 30).opacity / 100
    const b = layerValues(upper, i / 30).opacity / 100
    pixel(i, 120, 80, [255 * a * (1 - b), 255 * b, 255 * (1 - a) * (1 - b)])
  }
})

test('zooming a transparent PNG interpolates the visible color, never the hidden RGB', async (t) => {
  const { add, place, movie } = await fixture(t, 1)
  const icon = await add(
    'icon.png',
    'color=lime:s=8x8,format=rgba,drawbox=x=0:y=0:w=4:h=8:color=red@0:t=fill:replace=1',
  )
  place(icon, {
    ...base,
    keys: [
      { time: 0, x: 50, y: 50, scale: 65 },
      { time: 1, x: 50, y: 50, scale: 100 },
    ],
  })
  const pixel = await movie()
  for (let n = 0; n < 30; n++) {
    pixel(n, 90, 80, [0, 0, 255])
    // Different swscale versions place the half-pixel boundary slightly
    // differently. Only the foreground green and background blue can mix.
    const [r, g, b] = pixel(n, 120, 80)
    assert.ok(r < 18 && g > 60 && b > 60, `frame ${n} at the edge got ${r},${g},${b}`)
    pixel(n, 150, 80, [0, 255, 0])
  }
})
