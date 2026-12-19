import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import type { Project } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
const size = { width: 160, height: 90 }
const signal = () => AbortSignal.timeout(30_000)
const pcm = (path: string) => ff('-i', path, '-ac', '2', '-ar', '48000', '-f', 's16le', '-')
const marker = (color: string) =>
  'data:image/png;base64,' +
  ff(
    '-f',
    'lavfi',
    '-i',
    `color=black@0:s=160x90,format=rgba,drawbox=w=40:h=40:color=${color}:t=fill:replace=1`,
    '-frames:v',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2pipe',
    '-',
  ).toString('base64')

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 窗口-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const p: Project = blank()
  async function add(color: string, hz: number) {
    const file = join(dir, color + '.mov')
    ff(
      '-f',
      'lavfi',
      '-i',
      `color=${color}:s=160x90:r=30:d=1`,
      '-f',
      'lavfi',
      '-i',
      `sine=f=${hz}:r=48000:d=1`,
      '-c:v',
      'libx264',
      '-c:a',
      'pcm_s16le',
      file,
    )
    const asset = await probe(file)
    p.assets.push(asset)
    p.sequence.push(asset.id)
  }
  await add('red', 440)
  const captions: Record<string, string> = {}
  async function encode(file: string, window?: { fromFrame: number; toFrame: number }, intermediate = true) {
    const output = join(dir, file + '.mp4')
    const progress: number[] = []
    await render(p, checkProject(p), output, size, captions, (n) => progress.push(n), signal(), {
      preview: { scale: 0.5, window, intermediate },
    })
    assert.equal(progress[0], 0)
    assert.equal(progress.at(-1), 1)
    assert.ok(progress.every((n, i) => n >= 0 && n <= 1 && (!i || n >= progress[i - 1])))
    return output
  }
  return { add, p, captions, encode }
}

test('a proof starting inside a crossfade preserves the full mix and active caption pose', async (t) => {
  const { add, p, captions, encode } = await fixture(t)
  await add('blue', 880)
  p.operations = [
    {
      id: 'fx',
      kind: 'effect',
      status: 'applied',
      start: 0,
      end: 2,
      effect: 'transition',
      params: { style: 'fade', duration: 0.4 },
    },
    { id: 'cue', kind: 'caption', status: 'applied', start: 0.6, end: 0.9, text: 'Cue', emphasis: true },
  ]
  const white = marker('white'),
    green = marker('lime')
  captions.cue = white
  for (let i = 0; i < 9; i++) captions['cue@' + i] = i === 6 ? green : white
  const full = await encode('full')
  const slice = await encode('slice', { fromFrame: 24, toFrame: 36 })
  const reference = pcm(full)
  assert.equal(reference.length, 48 * 1600 * 4)
  assert.ok(reference.some((n) => n !== 0))
  assert.ok(pcm(slice).equals(reference.subarray(24 * 1600 * 4, 36 * 1600 * 4)))
  const pixels = (path: string, x: number, y: number) =>
    ff('-i', path, '-vf', `crop=2:2:${x}:${y}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  for (const [x, y] of [
    [16, 16],
    [80, 40],
  ]) {
    const expected = pixels(full, x, y).subarray(24 * 12, 36 * 12)
    const actual = pixels(slice, x, y)
    assert.equal(actual.length, 12 * 12)
    assert.ok(actual.every((channel, i) => Math.abs(channel - expected[i]) < 12))
    if (x === 16) assert.ok(actual[0] < 12 && actual[1] > 230 && actual[2] < 12)
    else assert.ok(actual[0] > 95 && actual[2] > 95)
  }
  const playable = await encode('playable', { fromFrame: 24, toFrame: 36 }, false)
  assert.equal((await probe(playable)).duration, 0.4)
  assert.equal(
    execFileSync(binary('ffprobe'), [
      '-v',
      'error',
      '-select_streams',
      'a',
      '-show_entries',
      'stream=codec_name',
      '-of',
      'csv=p=0',
      playable,
    ])
      .toString()
      .trim(),
    'aac',
  )
})

test('the last partial frame is padded or trimmed to the nearest frame and invalid windows are rejected', async (t) => {
  const { p, encode } = await fixture(t)
  p.ranges = [{ in: 0, out: 0.985 }]
  const last = pcm(await encode('padded', { fromFrame: 29, toFrame: 30 }))
  assert.equal(last.length, 1600 * 4)
  assert.ok(last.subarray(0, 880 * 4).some((n) => n !== 0))
  assert.ok(last.subarray(880 * 4).every((n) => n === 0))
  p.ranges = [{ in: 0, out: 0.98 }]
  assert.equal(pcm(await encode('trimmed')).length, 29 * 1600 * 4)
  for (const [fromFrame, toFrame] of [
    [-1, 1],
    [0, 30],
    [2, 2],
    [0.25, 2],
    [1, NaN],
  ]) {
    await assert.rejects(encode('invalid', { fromFrame, toFrame }), /帧范围无效/)
  }
})
