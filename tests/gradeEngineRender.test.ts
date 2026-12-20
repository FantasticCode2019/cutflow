import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { effectDraft } from '../src/core/effects'
import { frameClock } from '../src/core/encoding'
import { compileGrade, readGrade, type Grade } from '../src/core/grade'
import type { Project } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'
import { gradeFrame } from '../src/desktop/media/gradeFrame'
import { gradeRenderer } from '../src/desktop/media/gradeLut'

const ff = (args: string[], cwd?: string) =>
  execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args], { cwd, maxBuffer: 10 * 1024 ** 2 })
async function staging(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-grade-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const signal = () => AbortSignal.timeout(60_000)
const grade = (start: number, end: number, params: Grade) => ({
  ...effectDraft('grade', blank(), start, end),
  params: readGrade(params),
})

test('batch grading reuses LUTs, preserves gaps and passes through the exact original YUV planes outside the edit', async (t) => {
  const dir = await staging(t)
  const graph: string[] = []
  const apply = gradeRenderer(graph, dir, signal(), frameClock(30), 1)
  const warm = { temperature: 85 }
  assert.equal(await apply([grade(0, 1, {}), grade(0, 1, { ...warm, mix: 0 })], '[0:v]', 'bypass'), '[0:v]')
  assert.deepEqual(graph, [])
  assert.deepEqual(await readdir(dir), [])
  const output = await apply(
    [
      grade(0.11, 0.26, warm),
      grade(0.2, 0.32, warm),
      grade(0.6, 0.7, warm),
      grade(0.6, 0.7, { green50: 65 }),
    ],
    '[0:v]',
    'out',
  )
  assert.equal(graph.join('').match(/lut3d=/g)?.length, 2)
  assert.equal(graph.join('').match(/format=gbrp16le/g)?.length, 1)
  const input = ['-f', 'lavfi', '-i', 'testsrc2=s=64x64:r=30:d=1']
  const raw = ['-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1']
  const original = ff([...input, ...raw], dir)
  const edited = ff([...input, '-filter_complex', graph.join(';'), '-map', output, ...raw], dir)
  const stride = 64 * 64 * 1.5
  assert.equal(edited.length, 30 * stride)
  for (let n = 0; n < 30; n++) {
    const a = n * stride,
      b = a + stride
    assert.equal(
      !edited.subarray(a, b).equals(original.subarray(a, b)),
      (n >= 4 && n < 10) || (n >= 18 && n < 21),
      'frame ' + n,
    )
  }
  await apply([grade(0, 1, warm)], output, 'more')
  assert.equal((await readdir(dir)).length, 2)
})

test('LUT generation can be cancelled without publishing a partial pass', async (t) => {
  const dir = await staging(t)
  const controller = new AbortController()
  const graph: string[] = []
  const apply = gradeRenderer(graph, dir, controller.signal, frameClock(30), 1)
  const task = apply([grade(0, 1, { redHue: 21 })], '[0:v]', 'out')
  controller.abort()
  await assert.rejects(task, { name: 'AbortError' })
  assert.deepEqual(graph, [])
  assert.deepEqual(await readdir(dir), [])
})

const size = { width: 256, height: 144 }
const colors = ['808080', 'c63741', 'd1aa25', '37c466', '29bbd1', '3965c0', 'c936b1', '403833']
async function fixture(dir: string) {
  const file = join(dir, 'swatches.mp4')
  const bars = colors.map((c, i) => 'drawbox=x=' + i * 32 + ':y=0:w=32:h=144:c=0x' + c + ':t=fill')
  ff([
    '-f',
    'lavfi',
    '-i',
    ['color=s=256x144:r=30:d=1', ...bars].join(','),
    '-c:v',
    'libx264',
    '-crf',
    '0',
    file,
  ])
  const asset = await probe(file)
  return { ...blank(), assets: [asset], sequence: [asset.id], fps: 29.97 }
}

function read(file: string) {
  const data = ff(['-i', file, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'])
  const stride = 3 * size.width * size.height
  return {
    frames: data.length / stride,
    rgb(n: number, bar: number): [number, number, number] {
      const k = n * stride + (72 * size.width + bar * 32 + 16) * 3
      return [data[k], data[k + 1], data[k + 2]]
    },
  }
}

async function exportMovie(dir: string, p: Project) {
  const file = join(dir, 'graded.mp4')
  await render(p, checkProject(p), file, size, {}, () => {}, signal())
  return read(file)
}

test('decoded NTSC swatches follow the same balance, curves, selective HSL and mix used for shot matching', async (t) => {
  const dir = await staging(t)
  const p = await fixture(dir)
  const input = read(p.assets[0].path)
  const settings = {
    temperature: 46,
    tint: -15,
    master25: 30,
    master50: 56,
    red50: 48,
    green75: 82,
    blue25: 18,
    redHue: 24,
    greenLight: 40,
    blueSat: -60,
    magentaHue: -28,
    mix: 76,
  }
  const sample = compileGrade(settings)
  p.operations = [grade(0.12, 0.63, settings)]
  const output = await exportMovie(dir, p)
  assert.equal(output.frames, 30)
  for (let n = 0; n < output.frames; n++) {
    for (let i = 0; i < colors.length; i++) {
      const src = input.rgb(0, i)
      const expected = n >= 4 && n < 19 ? sample(...src) : src
      const actual = output.rgb(n, i)
      assert(
        expected.every((v, j) => Math.abs(v - actual[j]) <= 8),
        JSON.stringify({ n, i, src, actual, expected }),
      )
    }
  }
})

test('two identical shot corrections across a dissolve affect the overlap just once', async (t) => {
  const dir = await staging(t)
  const p = await fixture(dir)
  p.sequence.push(p.sequence[0])
  const params = { temperature: 100 }
  p.operations = [effectDraft('transition', p, 0, 2), grade(0, 1, params), grade(1, 2, params)]
  assert.ok(checkProject(p).transitions?.length)
  const output = await exportMovie(dir, p)
  for (let n = 0; n < output.frames; n++) {
    const [r, g, b] = output.rgb(n, 0)
    assert(
      Math.abs(r - 168) < 6 && Math.abs(g - 128) < 6 && Math.abs(b - 87) < 6,
      JSON.stringify({ n, r, g, b }),
    )
  }
})

test('the scope frame honors dissolves on the output clock, excludes text and rejects invalid frames', async (t) => {
  const dir = await staging(t)
  const p = await fixture(dir)
  p.sequence.push(p.sequence[0])
  p.operations = [effectDraft('transition', p, 0, 2), grade(0, 2, { temperature: 100 })]
  const timeline = checkProject(p)
  const tr = timeline.transitions![0]
  const mid = frameClock(29.97).frame((tr.start + tr.end) / 2)
  const picture = await gradeFrame(p, timeline, mid, signal())
  const k = (Math.floor(picture.height / 2) * picture.width + Math.floor(picture.width / 16)) * 4
  assert(Math.abs(picture.data[k] - 168) < 6 && Math.abs(picture.data[k + 2] - 87) < 6)
  const withTitle = {
    ...timeline,
    captions: [{ start: 0, end: timeline.duration, id: 'sub', text: '字幕' }],
    effects: [...timeline.effects!, { ...effectDraft('graphic', p, 0, timeline.duration), text: '标题' }],
  }
  const titled = await gradeFrame(p, withTitle, mid, signal())
  assert.deepEqual(titled.data, picture.data)
  await assert.rejects(gradeFrame(p, timeline, -1, signal()), /取样帧/)
  await assert.rejects(gradeFrame(p, timeline, mid, AbortSignal.abort()), { name: 'AbortError' })
})
