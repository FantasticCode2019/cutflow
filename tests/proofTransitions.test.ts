import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { defaults } from '../src/core/effects'
import { graphicCues } from '../src/core/graphics'
import { proofPlan } from '../src/core/proof'
import type { Project, Timeline } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'

const size = { width: 96, height: 64 }
const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args], { maxBuffer: 4 * 1024 * 1024 })
const marker = (x: number, color: string) =>
  'data:image/png;base64,' +
  ff(
    '-f',
    'lavfi',
    '-i',
    `color=black@0:s=96x64,format=rgba,drawbox=x=${x}:y=0:w=24:h=24:color=${color}:t=fill:replace=1`,
    '-frames:v',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2pipe',
    '-',
  ).toString('base64')

test('segmented proof windows match the full clock through a 10s crossfade, animation and retiming', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow proof-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  async function source(name: string, filter: string, hz: number, duration: number) {
    const file = join(dir, name + '.mov')
    ff(
      '-f',
      'lavfi',
      '-i',
      filter,
      '-f',
      'lavfi',
      '-i',
      `sine=f=${hz}:r=48000:d=${duration}`,
      '-c:v',
      'libx264',
      '-c:a',
      'pcm_s16le',
      file,
    )
    return probe(file)
  }
  const first = await source('first', 'color=red:s=96x64:r=30:d=10.4', 440, 10.4)
  // An alternating incoming picture exposes one-frame shifts after the guard.
  const second = await source(
    'second',
    "color=blue:s=96x64:r=30:d=3,drawbox=c=lime:t=fill:enable='gte(t,0.5)*mod(n,2)'",
    973,
    3,
  )
  const p: Project = {
    ...blank(),
    assets: [first, second],
    sequence: [first.id, second.id],
    ranges: [
      { in: 0, out: 10.211 },
      { in: 0, out: 3 },
    ],
    operations: [
      {
        kind: 'effect',
        id: 'blend',
        effect: 'transition',
        start: 0,
        end: 13,
        status: 'applied',
        params: { style: 'fade', duration: 0.4 },
      },
      { kind: 'speed', id: 'speed', value: 1.25, start: 11.211, end: 12.461, status: 'applied' },
      { kind: 'caption', id: 'cue', text: 'Cue', start: 9.9, end: 10.2, emphasis: true, status: 'applied' },
      {
        kind: 'effect',
        effect: 'graphic',
        id: 'bar',
        params: { ...defaults('graphic'), style: 'progress' },
        start: 10.4,
        end: 11.4,
        status: 'applied',
      },
    ],
  }
  const timeline = checkProject(p)
  assert.ok(timeline.transitions!.some((tr) => tr.start < 10 && tr.end > 10))
  const bitmap: Record<string, string> = { cue: marker(0, 'white') }
  for (let i = 0; i < 9; i++) bitmap['cue@' + i] = i === 3 ? marker(0, 'lime') : bitmap.cue
  const poses = [marker(72, 'yellow'), marker(72, 'magenta')]
  const graphics = graphicCues(timeline)
  assert.ok(graphics.length > 10)
  graphics.forEach((cue, i) => (bitmap[cue.id] = poses[i % 2]))

  const rowBytes = size.width * 2 * 3
  const frameBytes = 1600 * 2 * 2
  async function encode(t: Timeline, window?: { fromFrame: number; toFrame: number }) {
    const out = join(dir, 'proof.mp4')
    await render(p, t, out, size, bitmap, () => {}, AbortSignal.timeout(30_000), {
      preview: { scale: 1, window, intermediate: true },
    })
    return {
      row: ff('-i', out, '-vf', 'crop=96:2:0:10', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'),
      pcm: ff('-i', out, '-ac', '2', '-ar', '48000', '-f', 's16le', '-'),
    }
  }
  const full = await encode(timeline)
  const pixel = (frame: number, x: number) =>
    full.row.subarray(frame * rowBytes + x * 3, frame * rowBytes + x * 3 + 3)
  assert.ok(pixel(300, 48)[0] > 90 && pixel(300, 48)[2] > 90)
  assert.ok(pixel(300, 12)[1] > 230 && pixel(300, 12)[0] < 20)
  assert.ok(pixel(307, 84)[2] > 230 && pixel(308, 84)[2] < 20)

  // Cover the whole sequence, then start in the transition and finally select
  // a range entirely inside the tempo filter. Both windows need prior frames.
  const selections: ([number, number] | undefined)[] = [undefined, [10.011, 11.43], [11.035, 11.38]]
  for (const selection of selections) {
    const plan = proofPlan(timeline, selection)
    assert.equal(plan.continuous, false)
    assert.equal(plan.fromFrame, selection ? Math.floor(selection[0] * 30) : 0)
    assert.equal(plan.toFrame, selection ? Math.ceil(selection[1] * 30) : Math.round(timeline.duration * 30))
    if (selection) assert.ok(plan.parts[0].window.fromFrame > 0)
    if (plan.fromFrame <= 300) {
      assert.equal(plan.parts.length, 2)
      assert.ok(plan.fromFrame + plan.parts[0].frames > 10.211 * 30)
    }
    let cursor = plan.fromFrame
    for (const part of plan.parts) {
      const sample = await encode(part.timeline, part.window)
      const end = cursor + part.frames
      assert.equal(sample.row.length, part.frames * rowBytes)
      // Compare raw ALAC samples and the left caption, center picture and
      // right graphic separately, allowing minor H.264 quantization differences.
      assert.ok(
        sample.pcm.equals(full.pcm.subarray(cursor * frameBytes, end * frameBytes)),
        `audio ${cursor}..${end}`,
      )
      for (let frame = cursor; frame < end; frame++) {
        for (const x of [12, 48, 84]) {
          const i = (frame - cursor) * rowBytes + x * 3
          const actual = sample.row.subarray(i, i + 3)
          const expected = pixel(frame, x)
          assert.ok(
            expected.every((v, j) => Math.abs(v - actual[j]) < 14),
            `frame ${frame} x=${x} expected ${[...expected]}, got ${[...actual]}`,
          )
        }
      }
      cursor = end
    }
    assert.equal(cursor, plan.toFrame)
  }
})
