import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCanvas } from '@napi-rs/canvas'
import {
  applyCaptionStyle,
  captionPresets,
  defaultCaptionStyle,
  validateCaptionStyle,
} from '../src/core/captionStyle'
import { blank, checkProject, editSnapshot, editVersion, serialize } from '../src/core/document'
import { openHistory, appendEdit, restoreEdit } from '../src/core/editorHistory'
import { priorSteps } from '../src/core/history'
import { proofPlan } from '../src/core/proof'
import { bilingualCaptions } from '../src/core/bilingual'
import { prepareRecipe, toRecipe } from '../src/core/interchange'
import { serializeSrt } from '../src/core/transcript'
import { openProject } from '../src/desktop/openProject'
import { projectText } from '../src/desktop/projectStore'
import { editProject } from '../src/cli/edit'
import { cliFrames } from '../src/cli/frames'
import { paint, paintCaptions } from '../src/ui/captionPaint'
import type { Asset, Cue, Operation, Project } from '../src/core/types'

const video: Asset = {
  kind: 'video',
  path: 'talk.mp4',
  name: 'talk.mp4',
  id: 'v',
  url: '',
  width: 1280,
  height: 720,
  fps: 30,
  duration: 16,
  hasAudio: true,
}
const transcript: Cue[] = ['主持人', '嘉宾', '主持人'].map((speaker, i) => ({
  id: 'cue' + i,
  start: 2 * i,
  end: 2 * i + 2,
  speaker,
  text: 'Hello',
}))
const operations: Operation[] = transcript.map(({ id: cueId, text, start, end }, i) => ({
  id: 'op' + i,
  kind: 'caption',
  cueId,
  start,
  end,
  text,
  status: 'applied',
  ...(i === 2 && { emphasis: true }),
}))
const p: Project = {
  ...blank(),
  assets: [video],
  sequence: ['v'],
  transcript,
  operations: [
    ...operations,
    { id: 'manual', kind: 'caption', start: 8, end: 12, text: '手动字幕', status: 'applied' },
    { id: 'audio', kind: 'volume', start: 0, end: 2, value: 0.2, status: 'applied' },
    { id: 'off', kind: 'caption', start: 14, end: 15, text: '隐藏', status: 'disabled' },
  ],
}
const style = { ...defaultCaptionStyle(), color: '#f9e961', x: 34, y: 27, backgroundOpacity: 85 }
const edit = { ...operations[0], captionStyle: style }

test('single, speaker and full-project scopes only transfer styling and create one undo step', () => {
  const before = structuredClone(p)
  const single = applyCaptionStyle(p, edit, 'single')
  assert.equal(single[0], edit)
  assert.deepEqual(single.slice(1), p.operations.slice(1))
  const change = { ...edit, text: '新文字', end: 1.75 }
  const speaker = applyCaptionStyle(p, change, 'speaker')
  assert.deepEqual(speaker, [
    change,
    operations[1],
    { ...operations[2], captionStyle: style },
    ...p.operations.slice(3),
  ])
  assert.throws(() => applyCaptionStyle(p, p.operations[3], 'speaker'), /说话人/)
  const all = applyCaptionStyle(p, edit, 'all')
  assert.deepEqual(
    all,
    p.operations.map((op) => (op.kind === 'caption' ? { ...op, captionStyle: style } : op)),
  )
  assert.deepEqual(applyCaptionStyle({ ...p, operations: all }, operations[0], 'all'), p.operations)
  assert.deepEqual(applyCaptionStyle(p, { ...edit, id: 'new' }, 'single').slice(0, -1), p.operations)
  assert.deepEqual(applyCaptionStyle(p, p.operations[4], 'single'), p.operations)
  const state = appendEdit(openHistory(p, '打开'), { operations: all }, '应用预设')
  const undo = restoreEdit(state, 0)!
  assert.deepEqual(undo.edited, checkProject(p))
  assert.deepEqual(restoreEdit(undo, 1)!.edited, state.edited)
  assert.deepEqual(p, before)
})

test('styled captions survive v7 project, variant, and undo serialization with fresh media IDs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-caption-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const asset = { ...video, path: join(dir, video.name) }
  await writeFile(asset.path, 'stub')
  const original = { ...p, assets: [asset] }
  const styled = { ...original, revision: 1, operations: applyCaptionStyle(original, edit, 'all') }
  const variant = { ...editSnapshot(styled), id: 'styled', name: '样式' }
  assert.equal(editVersion(original), 1)
  assert.equal(JSON.parse(serialize({ ...original, versions: [variant] })).version, 7)
  assert.equal(JSON.parse(serialize({ ...styled, assets: [{ ...asset, gif: true }] })).version, 7)
  const state = appendEdit(openHistory(original, '初稿'), { operations: styled.operations }, '样式')
  const restored = appendEdit(state, { operations: p.operations }, '清除')
  const save = async (history: typeof state) => {
    const raw = projectText(history.history.at(-1)!.project, priorSteps(history.history))
    assert.equal(JSON.parse(raw).version, 7)
    const file = join(dir, 'captions.cutflow')
    await writeFile(file, raw)
    const opened = await openProject(
      file,
      { ingest: async () => [{ ...asset, id: 'loaded' }] },
      async () => null,
      AbortSignal.timeout(3000),
    )
    assert(opened)
    return opened
  }
  const first = await save(state)
  assert.deepEqual(checkProject(first.project).captions, state.edited.captions)
  assert.equal(first.history.length, 1)
  assert.deepEqual(first.history[0].project.operations, p.operations)
  const second = await save(restored)
  assert.deepEqual(second.history.at(-1)!.project.operations, styled.operations)
})

test('partial CLI styling, reset, validation and caption locks share desktop semantics', () => {
  const step = {
    kind: 'caption-style',
    id: 'op0',
    scope: 'speaker',
    captionStyle: { color: style.color, x: 34, y: 27, backgroundOpacity: 85 },
  }
  const styled = editProject(p, [step])
  assert.deepEqual(styled.operations, applyCaptionStyle(p, edit, 'speaker'))
  const changed = editProject(styled, [{ ...step, scope: 'single', captionStyle: { size: 98 } }])
  assert.deepEqual(changed.operations[0].captionStyle, { ...style, size: 98 })
  assert.deepEqual(changed.operations[2].captionStyle, style)
  assert.deepEqual(editProject(styled, [{ ...step, captionStyle: null }]), p)
  const add = { kind: 'caption', text: 'new', start: 12, end: 14, captionStyle: { font: 'mono' } }
  const next = editProject(p, [add])
  assert.deepEqual(checkProject(next).captions.at(-1)?.captionStyle, {
    ...defaultCaptionStyle(),
    font: 'mono',
  })
  for (const value of [
    undefined,
    {},
    [],
    { unsafe: true },
    { font: '__proto__' },
    { size: 0 },
    { strokeWidth: 19 },
    { x: Infinity },
    { y: NaN },
    { lineHeight: 0.99 },
    { backgroundOpacity: 101 },
    { safeArea: -1 },
    { color: 'red' },
    { backgroundColor: '#fff' },
    { strokeColor: '#ff00fa10' },
  ]) {
    assert.throws(() => editProject(p, [{ ...step, captionStyle: value }]), /第 1 步/)
  }
  assert.throws(() => editProject(p, [{ ...step, scope: 'track' }]), /scope/)
  assert.throws(() => editProject(p, [{ ...step, id: 'audio' }]), /找不到字幕/)
  assert.throws(() => editProject({ ...p, trackLocks: ['caption'] }, [step]), /字幕轨已锁定/)
  assert.throws(
    () => checkProject({ ...p, operations: [{ ...p.operations[4], captionStyle: style }] }),
    /字幕样式/,
  )
  assert.throws(
    () =>
      checkProject({
        ...p,
        operations: [{ ...edit, status: 'disabled', captionStyle: { ...style, size: -1 } }],
      }),
    /字幕样式/,
  )
  for (const preset of captionPresets) validateCaptionStyle(preset.style)
})

test('bilingual edits and sliced proofs retain styling, plain SRT remains clean, lossy recipes are flagged', () => {
  const styled = { ...p, operations: applyCaptionStyle(p, edit, 'all') }
  const timeline = checkProject(styled)
  assert.equal(serializeSrt(timeline.captions), serializeSrt(checkProject(p).captions))
  const translated = bilingualCaptions(styled, new Map([['cue0', '你好']]), 'source-first')
  assert.equal(translated[0].text, 'Hello\n你好')
  assert.deepEqual(translated[0].captionStyle, style)
  const parts = proofPlan(timeline, [9, 11]).parts
  assert.equal(parts.length, 2)
  for (const part of parts) assert.deepEqual(part.timeline.captions[0].captionStyle, style)
  assert.throws(() => toRecipe(styled, 'out.srt'), /自定义字幕样式/)
  const { conflicts } = prepareRecipe(styled, timeline, 'out.srt')
  assert.deepEqual(
    conflicts[0].operations,
    timeline.captions.map((c) => c.id),
  )
})

test('identical text with distinct styling never shares a cached bitmap across preview or headless export', async () => {
  const t = checkProject({ ...p, operations: applyCaptionStyle(p, edit, 'single') })
  t.captions.push({ ...t.captions[0], id: 'duplicate' })
  const size = { width: 640, height: 360 }
  const canvas = createCanvas(size.width, size.height)
  const surface = canvas as unknown as HTMLCanvasElement
  let encoded = 0
  const images = await paintCaptions(t.captions, surface, async () => {
    encoded++
    return canvas.toDataURL('image/png')
  })
  assert.equal(encoded, Object.keys(images).length - 1)
  assert.equal(images.op0, images.duplicate)
  assert.notEqual(images.op0, images.op1)
  assert.notEqual(images.op2, images['op2@0'])
  const cli = await cliFrames(t, size, AbortSignal.timeout(10000))
  assert.deepEqual(images, cli)
  paint(surface, 'Hello', false, 9, style)
  assert.equal(canvas.toDataURL('image/png'), images.op0)
})

test('text, thick outline, background and overshoot stay inside portrait and landscape safe areas', () => {
  for (const [width, height] of [
    [640, 360],
    [360, 640],
    [480, 480],
  ]) {
    const canvas = createCanvas(width, height)
    const surface = canvas as unknown as HTMLCanvasElement
    for (const frame of [0, 5, 9]) {
      const atEdge = { ...style, safeArea: 20, x: 0, y: 100, strokeWidth: 18, size: 165 }
      paint(surface, '旅程 · 你好\nThe quick fox 👨‍👩‍👧‍👦 jumped over the moon', true, frame, atEdge)
      const { data } = canvas.getContext('2d').getImageData(0, 0, width, height)
      let filled = 0
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 30) continue
        const pixel = (i - 3) / 4
        const x = pixel % width,
          y = Math.floor(pixel / width)
        assert(x >= width * 0.2 - 1 && x <= width * 0.8 && y >= height * 0.2 - 1 && y <= height * 0.8)
        filled++
      }
      assert(filled > 100)
    }
  }
})
