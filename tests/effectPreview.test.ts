import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { blank } from '../src/core/document'
import { effectDraft } from '../src/core/effects'
import { effectFramePlan } from '../src/core/effectPreview'
import { proofPlan } from '../src/core/proof'
import type { Asset, Project } from '../src/core/types'
import { proof } from '../src/desktop/delivery'
import { binary, probe } from '../src/desktop/media'

function movie(duration = 10): Project {
  const clip: Asset = {
    id: 'main',
    name: 'Main',
    kind: 'video',
    path: '/main.mp4',
    url: '',
    duration,
    width: 640,
    height: 360,
    hasAudio: false,
    fps: 30,
  }
  return { ...blank(), sequence: [clip.id], assets: [clip] }
}

test('draft preview retains filter order, maps the source playhead through cuts and speed, and leaves history untouched', () => {
  const project = movie()
  const draft = effectDraft('mosaic', project, 2, 6)
  draft.status = 'disabled'
  project.operations = [
    { id: 'head', kind: 'cut', status: 'applied', start: 0, end: 1 },
    { id: 'double', kind: 'speed', status: 'applied', start: 1, end: 7, value: 2 },
    draft,
    effectDraft('color', project, 0, 10),
  ]
  const original = structuredClone(project)
  const edit = { ...draft, params: { ...draft.params, block: 48 } }
  const { frame, timeline, target, imageRange, shifted } = effectFramePlan(project, edit, 3.6)
  assert.equal(frame, 39)
  assert.equal(shifted, false)
  assert.deepEqual(imageRange, [0, 3])
  assert.deepEqual(
    timeline.effects?.map((o) => o.effect),
    ['mosaic', 'color'],
  )
  assert.equal(target.operations[2].params!.block, 48)
  assert.equal(target.operations[2].status, 'applied')
  assert.deepEqual(project, original)
  assert.equal(edit.status, 'disabled')
  assert.equal(effectFramePlan(project, edit, 0.5).frame, 15)
  assert.equal(effectFramePlan(project, edit, 7).frame, 74)
  assert.throws(() => effectFramePlan(project, { ...edit, start: 0, end: 1 }, 0), /保留的画面/)
})

test('frame selection uses the first and last actually enabled frames, including NTSC and partial tails', () => {
  const project = movie(2.02)
  const pending = effectDraft('color', project, 1.01, 2)
  pending.status = 'pending'
  assert.equal(effectFramePlan(project, pending, 0).frame, 31)
  assert.equal(effectFramePlan(project, pending, 2).frame, 59)
  assert.equal(effectFramePlan(project, pending, 0).shifted, true)
  assert.equal(project.operations.length, 0)
  assert.throws(() => effectFramePlan(project, { ...pending, end: 1.02 }, 0), /一帧/)
  for (const fps of [23.976, 24, 29.97, 30, 60]) {
    const { frame, range, timeline } = effectFramePlan({ ...project, fps }, { ...pending, end: 2.02 }, 2.02)
    const { fromFrame, toFrame } = proofPlan(timeline, range)
    assert.equal(fromFrame, frame)
    assert.equal(toFrame, frame + 1)
    assert.ok(range[1] <= timeline.duration)
  }
})

test('automatic rendering rejects invalid drafts and bounds expanded filter history, not project length', () => {
  const project = movie(3600)
  const draft = effectDraft('blur', project, 0, 3600)
  assert.equal(effectFramePlan(project, draft, 3599).frame, 3599 * 30)
  assert.throws(() => effectFramePlan(project, effectDraft('lut', project, 0, 5), 1), /cube/)
  assert.throws(() => effectFramePlan(project, { ...draft, start: NaN }, 1), /时间/)
  assert.throws(() => effectFramePlan({ ...project, fps: 60 }, draft, 30), /连续合成/)
  project.operations = [{ id: 'slow', kind: 'speed', status: 'applied', start: 0, end: 20, value: 0.5 }]
  assert.throws(() => effectFramePlan(project, draft, 10), /连续合成/)
  assert.ok(effectFramePlan(project, draft, 35))
  project.operations = [effectDraft('denoise', project, 0, 5)]
  assert.throws(() => effectFramePlan(project, draft, 1), /连续合成/)
})

test('real one-frame proofs show grading, LUT, blur and mosaic pixels and invalidate on parameter changes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-effect-frame-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'grid.mp4')
  const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=black:s=640x360:r=30:d=2,drawgrid=w=8:h=8:t=2:c=white',
    '-c:v',
    'libx264',
    path,
  )
  const clip = await probe(path)
  const project: Project = { ...blank(), assets: [clip], sequence: [clip.id] }
  const signal = AbortSignal.timeout(30_000)
  const preview = async (draft: ReturnType<typeof effectDraft>, fps = 30) => {
    const { range, target } = effectFramePlan({ ...project, fps }, draft, 0.75)
    const result = await proof(target, join(dir, 'proofs'), {}, () => {}, signal, 'current', 720, range)
    const pixels = ff('-i', result, '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
    assert.equal(pixels.length, 640 * 360)
    const region = (x: number) => {
      const line = pixels.subarray(180 * 640 + x, 180 * 640 + x + 64)
      return {
        mean: line.reduce((a, b) => a + b, 0) / line.length,
        spread: Math.max(...line) - Math.min(...line),
      }
    }
    return { path: result, center: region(288), edge: region(16) }
  }
  const grade = effectDraft('color', project, 0, 2)
  grade.params!.brightness = 0.5
  const light = await preview(grade)
  assert.equal((await preview(grade)).path, light.path)
  grade.params!.brightness = -0.5
  const dark = await preview(grade)
  assert.notEqual(dark.path, light.path)
  assert.ok(light.center.mean > dark.center.mean + 90)
  const lut = effectDraft('lut', project, 0, 2)
  lut.params!.cube = 'LUT_3D_SIZE 2\n' + '1 1 1\n'.repeat(8)
  assert.ok((await preview(lut, 29.97)).center.mean > 240)
  for (const id of ['blur', 'mosaic']) {
    const draft = effectDraft(id, project, 0, 2)
    if (id === 'mosaic') draft.params!.block = 32
    const { center, edge } = await preview(draft)
    assert.ok(center.spread < 40 && edge.spread > 190, JSON.stringify({ id, center, edge }))
  }
})
