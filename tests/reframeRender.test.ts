import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { delivery } from '../src/core/delivery'
import { frameClock } from '../src/core/encoding'
import { sliceTimeline } from '../src/core/proof'
import type { Reframe } from '../src/core/reframe'
import type { Asset, Project } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'
import { proof } from '../src/desktop/delivery'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
const quiet = () => {}
const signal = () => AbortSignal.timeout(60_000)
const size = { width: 90, height: 160 }
const bars =
  'color=red:s=512x288:r=30:d=4,drawbox=x=170:y=0:w=172:h=ih:c=lime:t=fill,drawbox=x=342:y=0:w=170:h=ih:c=blue:t=fill'

async function workspace(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-portrait-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
function project(asset: Asset, reframe: Reframe, start = 0, end = 1): Project {
  return {
    ...blank(),
    ratio: '9:16',
    assets: [asset],
    sequence: [asset.id],
    ranges: [{ in: start, out: end }],
    operations: [{ id: 'pan', kind: 'reframe', status: 'applied', start: 0, end: end - start, reframe }],
  }
}
function pixels(path: string, x = '(iw-2)/2', y = '(ih-2)/2') {
  const bytes = ff('-i', path, '-vf', `crop=2:2:${x}:${y}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  return Array.from({ length: bytes.length / 12 }, (_, i) => {
    const [r, g, b] = bytes.subarray(i * 12, i * 12 + 3)
    if (r > 200 && g > 200 && b > 200) return 'W'
    if (Math.max(r, g, b) < 45) return 'K'
    return r > 170 ? 'R' : g > 170 ? 'G' : b > 170 ? 'B' : '?'
  }).join('')
}

test('portrait keyframes use original file time through in-points, speed, NTSC and a sliced proof', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'source.mp4')
  ff('-f', 'lavfi', '-i', bars, '-c:v', 'libx264', source)
  const p = project(
    await probe(source),
    {
      x: 50,
      y: 50,
      keys: [
        { time: 1.25, x: 10, y: 50 },
        { time: 2.75, x: 90, y: 50 },
      ],
    },
    1,
    3,
  )
  p.fps = 29.97
  p.operations.push({ id: 'speed', kind: 'speed', start: 0, end: 2, status: 'applied', value: 2 })
  const timeline = checkProject(p)
  const fps = frameClock(p.fps).fps
  const out = join(dir, 'full.mp4')
  await render(p, timeline, out, size, {}, quiet, signal())
  const colors = pixels(out)
  assert.equal(colors.length, 30)
  assert.equal(colors[0] + colors[8] + colors[13] + colors[18] + colors[23] + colors[29], 'RRGGBB')
  const part = join(dir, 'part.mp4')
  await render(p, sliceTimeline(timeline, 12, 27, fps), part, size, {}, quiet, signal(), {
    preview: { scale: 1 },
  })
  assert.equal(pixels(part), colors.slice(12, 27))
  const selection = join(dir, 'selection.mp4')
  await render(p, timeline, selection, size, {}, quiet, signal(), { selection: [12 / fps, 27 / fps] })
  assert.equal(pixels(selection), colors.slice(12, 27))
})

test('vertical templates use the selected center while landscape, original and square outputs ignore it', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'photo.png')
  ff('-f', 'lavfi', '-i', bars, '-frames:v', '1', source)
  const p = project(await probe(source), { x: 0, y: 0 })
  p.ratio = '16:9'
  const timeline = checkProject(p)
  for (const [id, dimensions, expected] of [
    ['shorts', size, 'R'],
    ['youtube', { width: 160, height: 90 }, 'G'],
    ['linkedin', { width: 160, height: 160 }, 'G'],
  ] as const) {
    const out = join(dir, id + '.mp4')
    const target = delivery(p, id)
    await render(target.project, timeline, out, dimensions, {}, quiet, signal(), target.template)
    assert.equal(pixels(out), expected.repeat(30))
  }
  p.ratio = 'original'
  const original = join(dir, 'original.mp4')
  await render(p, timeline, original, { width: 160, height: 90 }, {}, quiet, signal())
  assert.equal(pixels(original), 'G'.repeat(30))
  const preview = await proof(p, join(dir, 'proof'), {}, quiet, signal(), 'shorts')
  assert.equal(pixels(preview), 'R'.repeat(30))
  p.operations[0].reframe = { x: 100, y: 0 }
  const other = await proof(p, join(dir, 'proof'), {}, quiet, signal(), 'shorts')
  assert.notEqual(other, preview)
  assert.equal(pixels(other), 'B'.repeat(30))
})

test('original and portrait proofs with identical output dimensions do not share framing', async (t) => {
  const dir = await workspace(t)
  const tall = join(dir, 'first.png'),
    wide = join(dir, 'second.png')
  ff('-f', 'lavfi', '-i', 'color=black:s=180x320', '-frames:v', '1', tall)
  ff('-f', 'lavfi', '-i', bars, '-frames:v', '1', wide)
  const first = await probe(tall),
    second = await probe(wide)
  const p = project(second, { x: 95, y: 50 })
  p.assets.unshift(first)
  p.sequence.unshift(first.id)
  p.ranges!.unshift({ in: 0, out: 0.5 })
  p.operations[0].start = 0.5
  p.operations[0].end = 1.5
  const cache = join(dir, 'proof')
  const original = await proof({ ...p, ratio: 'original' }, cache, {}, quiet, signal())
  const portrait = await proof(p, cache, {}, quiet, signal())
  assert.notEqual(original, portrait)
  assert.equal(pixels(original), 'K'.repeat(15) + 'G'.repeat(30))
  assert.equal(pixels(portrait), 'K'.repeat(15) + 'B'.repeat(30))
})

test('a tall still pans vertically across 64 keys and a GIF pans horizontally', async (t) => {
  const dir = await workspace(t)
  for (const ext of ['png', 'gif']) {
    const source = join(dir, 'pan.' + ext)
    const photo = ext === 'png'
    const tall =
      'color=red:s=180x960,drawbox=x=0:y=320:w=iw:h=320:c=lime:t=fill,drawbox=x=0:y=640:w=iw:h=320:c=blue:t=fill'
    if (photo) ff('-f', 'lavfi', '-i', tall, '-frames:v', '1', source)
    else ff('-f', 'lavfi', '-i', bars, '-t', '1', '-r', '10', source)
    const keys = Array.from({ length: 64 }, (_, i) => ({
      time: i / 63,
      x: photo ? 50 : (i * 100) / 63,
      y: photo ? (i * 100) / 63 : 50,
    }))
    const p = project(await probe(source), { x: 50, y: 50, keys })
    const out = join(dir, ext + '.mp4')
    await render(p, checkProject(p), out, photo ? size : { width: 180, height: 320 }, {}, quiet, signal())
    const colors = pixels(out)
    assert.equal(colors.length, 30)
    assert.equal(colors[0] + colors[15] + colors[29], 'RGB')
  }
})

test('edge clamping precedes zoom and a push-in, preserving the cropped center', async (t) => {
  const dir = await workspace(t)
  const source = join(dir, 'marker.png')
  // The leftmost full-height 9:16 window on this 512x288 source centers at x=81.
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=black:s=512x288,drawbox=x=72:y=0:w=18:h=ih:c=white:t=fill',
    '-frames:v',
    '1',
    source,
  )
  const p = project(await probe(source), { x: 0, y: 0 })
  p.operations.push(
    { id: 'zoom', kind: 'zoom', start: 0, end: 1, status: 'applied', value: 2 },
    { id: 'motion', kind: 'motion', start: 0, end: 1, status: 'applied', value: 1.5 },
  )
  const out = join(dir, 'zoom.mp4')
  await render(p, checkProject(p), out, size, {}, quiet, signal())
  assert.equal(pixels(out), 'W'.repeat(30))
  assert.equal(pixels(out, '4'), 'K'.repeat(30))
  const edge = pixels(out, '56')
  assert.equal(edge[0] + edge.at(-1), 'KW')
})
