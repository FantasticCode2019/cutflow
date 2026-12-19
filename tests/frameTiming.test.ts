import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { defaultEncoding } from '../src/core/encoding'
import { blank, checkProject } from '../src/core/document'
import type { Asset, Project } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
const size = { width: 128, height: 64 }

// Eight high-contrast columns encode a frame's original index, even through
// lossy H.264 and YUV range conversion. A blank white background decodes as 255.
function indices(path: string) {
  const bytes = ff(
    '-i',
    path,
    '-vf',
    'crop=128:2:0:24',
    '-fps_mode',
    'passthrough',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    '-',
  )
  return Array.from({ length: bytes.length / 256 }, (_, frame) => {
    let index = 0
    for (let bit = 0; bit < 8; bit++) {
      if (bytes[frame * 256 + bit * 16 + 8] > 128) index |= 1 << bit
    }
    return index
  })
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 帧时钟-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'white.mp4')
  ff('-f', 'lavfi', '-i', 'color=white:s=128x64:r=30:d=2', '-c:v', 'libx264', path)
  const white = await probe(path)
  async function source(rate: string, sparse = false) {
    const input = join(dir, 'source-' + rate.replace('/', '-') + '.mp4')
    const pattern = "geq=lum='if(bitand(N,pow(2,trunc(X/16))),220,30)':cb=128:cr=128"
    const select = sparse ? ",select='not(between(n,6,13)+between(n,29,36))'" : ''
    ff(
      '-f',
      'lavfi',
      '-i',
      `nullsrc=s=128x64:r=${rate}:d=2`,
      '-vf',
      pattern + select,
      '-fps_mode',
      'vfr',
      '-c:v',
      'libx264',
      '-crf',
      '0',
      input,
    )
    const codes = indices(input)
    assert.deepEqual(codes.slice(0, 6), [0, 1, 2, 3, 4, 5])
    return probe(input)
  }
  async function frames(p: Project, fps: number) {
    const dest = join(dir, 'output.mp4')
    await render(p, checkProject(p), dest, size, {}, () => {}, AbortSignal.timeout(30_000), {
      encoding: { ...defaultEncoding, fps },
    })
    return indices(dest)
  }
  async function main(asset: Asset, start: number, duration: number, speed = 1, fps = 30) {
    return frames(
      {
        ...blank(),
        assets: [asset],
        sequence: [asset.id],
        ranges: [{ in: start, out: start + duration }],
        operations: [
          { id: 'speed', kind: 'speed', status: 'applied', start: 0, end: duration, value: speed },
        ],
      },
      fps,
    )
  }
  async function broll(asset: Asset, mediaOffset: number, fps = 30, camera = false) {
    return frames(
      {
        ...blank(),
        assets: [white, asset],
        sequence: [white.id],
        operations: [
          {
            id: 'insert',
            ...(camera
              ? { kind: 'effect' as const, effect: 'camera', params: { offset: mediaOffset } }
              : { kind: 'overlay' as const, mediaOffset }),
            assetId: asset.id,
            status: 'applied',
            start: 0.115,
            end: 1.73,
          },
        ],
      },
      fps,
    )
  }
  return { source, main, broll }
}

const expected = (count: number, frame: (time: number) => number) =>
  Array.from({ length: count }, (_, n) => frame(n / 30))

test('main and B-roll exports sample the current frame at 24, 25, 30 and 30000/1001 fps', async (t) => {
  const { source, main, broll } = await fixture(t)
  for (const rate of ['30', '24', '25', '30000/1001']) {
    const asset = await source(rate)
    const fps = rate === '30000/1001' ? 30000 / 1001 : Number(rate)
    const at = (time: number) => Math.floor(time * fps + 1e-7)
    assert.deepEqual(await main(asset, 0, 1.6), expected(48, at), 'main ' + rate)
    assert.deepEqual(
      await broll(asset, 0.125),
      expected(60, (t) => (t < 0.115 || t >= 1.73 ? 255 : at(t - 0.115 + 0.125))),
      'B-roll ' + rate,
    )
  }
})

test('fractional in-points and speed changes do not introduce extra repeated or dropped frames', async (t) => {
  const { source, main } = await fixture(t)
  const asset = await source('30')
  for (const speed of [0.5, 1.25, 2]) {
    assert.deepEqual(
      await main(asset, 1 / 30, 1, speed),
      expected(30 / speed, (t) => 1 + Math.floor(t * 30 * speed + 1e-7)),
      'speed ' + speed,
    )
  }
})

test('main and B-roll keep the previous image across VFR gaps including at the in-point', async (t) => {
  const { source, main, broll } = await fixture(t)
  const asset = await source('30', true)
  function at(time: number) {
    const n = Math.floor(time * 30 + 1e-7)
    if (n >= 6 && n <= 13) return 5
    if (n >= 29 && n <= 36) return 28
    return n
  }
  assert.deepEqual(
    await main(asset, 0.27, 1.5),
    expected(45, (t) => at(t + 0.27)),
  )
  assert.deepEqual(
    await broll(asset, 0.27),
    expected(60, (t) => (t < 0.115 || t >= 1.73 ? 255 : at(t - 0.115 + 0.27))),
  )
})

test('custom export rates sample original 60 fps media on primary, B-roll and camera tracks', async (t) => {
  const { source, main, broll } = await fixture(t)
  const asset = await source('60')
  for (const label of [23.976, 24, 25, 29.97, 37, 50, 59.94, 60]) {
    const fps = Number.isInteger(label) ? label : (Math.round(label) * 1000) / 1001
    const at = (seconds: number) => Math.floor(seconds * 60 + 1e-7)
    const samples = (fn: (seconds: number) => number) =>
      Array.from({ length: Math.round(2 * fps) }, (_, i) => fn(i / fps))
    assert.deepEqual(await main(asset, 0, 2, 1, label), samples(at), 'main ' + label)
    const layer = samples((t) => (t < 0.115 || t >= 1.73 ? 255 : at(t - 0.115 + 0.125)))
    assert.deepEqual(await broll(asset, 0.125, label), layer, 'B-roll ' + label)
    assert.deepEqual(await broll(asset, 0.125, label, true), layer, 'camera ' + label)
  }
})
