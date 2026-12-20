import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copySelection, pasteSelection, pasteAttributes, pasteConflict } from '../src/core/clipboard'
import { defaultCaptionStyle } from '../src/core/captionStyle'
import { blank, checkProject, serialize } from '../src/core/document'
import { openHistory, appendEdit, restoreEdit } from '../src/core/editorHistory'
import { compile } from '../src/core/timeline'
import type { Asset, Project, Operation, VideoLayer } from '../src/core/types'

const clips = (...clips: number[]) => ({ clips, ids: [] })
const cues = (...ids: string[]) => ({ ids, clips: [] })
const media = (id: string): Asset => ({
  id,
  name: id,
  path: id,
  url: '',
  duration: 10,
  width: 320,
  height: 180,
  fps: 30,
  hasAudio: true,
  kind: id === 'song' ? 'audio' : 'video',
  ...(id === 'sticker' ? { gif: true, duration: 0.5 } : {}),
})
const pose = (): VideoLayer => ({
  track: 1,
  sticker: true,
  x: 80,
  y: 25,
  scale: 40,
  rotation: 10,
  opacity: 80,
  keys: [
    { time: 1, x: 10, y: 25, scale: 20, easing: 'ease-out' },
    { time: 2, x: 60, y: 60, rotation: 30, opacity: 95 },
  ],
})
function op(kind: Operation['kind'], start: number, end: number, extra: Partial<Operation> = {}): Operation {
  return { id: kind, kind, start, end, status: 'applied', ...extra }
}
function project(): Project {
  return {
    ...blank(),
    assets: ['a', 'b', 'c', 'song', 'sticker'].map(media),
    sequence: ['a', 'b', 'c'],
    ranges: [
      { in: 1, out: 5 },
      { in: 0, out: 4 },
      { in: 1, out: 7 },
    ],
    operations: [
      op('speed', 0, 4, { value: 2 }),
      op('zoom', 0, 4, { value: 2 }),
      op('motion', 0, 4, { value: 1.2 }),
      op('volume', 0, 4, { value: 0.5 }),
      op('overlay', 1, 3, { assetId: 'sticker', layer: pose(), mediaOffset: 1 }),
      op('caption', 0.5, 2, {
        text: '复制',
        cueId: 'cue',
        emphasis: true,
        captionStyle: defaultCaptionStyle(),
      }),
      op('music', 0, 14, { assetId: 'song', value: 0.3 }),
      op('fade', 0, 4, { status: 'pending' }),
    ],
    transcript: [
      {
        id: 'cue',
        start: 0.5,
        end: 2,
        text: '复制',
        speaker: '甲',
        words: [{ text: '复制', start: 0, end: 1.5 }],
      },
    ],
  }
}

test('main-track duplicate keeps source trim, media offsets, linked text and active edits with fresh IDs', () => {
  const p = project()
  p.operations.push(
    op('music', 0, 4, { id: 'record', assetId: 'song', mediaOffset: 1, detached: true, value: 0.7 }),
  )
  const before = serialize(p)
  const data = copySelection(p, { clips: [0], ids: ['caption', 'overlay', 'record'] })
  const result = pasteSelection(p, data)
  assert.equal(result.time, 2)
  assert.deepEqual(result.selection, clips(1))
  const next = result.project
  assert.deepEqual(next.sequence, ['a', 'a', 'b', 'c'])
  const t = checkProject(next)
  assert.deepEqual(
    t.clips.slice(0, 2).map((c) => [c.in, c.out, c.speed, c.zoom, c.volume, c.motion]),
    [
      [1, 5, 2, 2, 0.5, 1.2],
      [1, 5, 2, 2, 0.5, 1.2],
    ],
  )
  assert.equal(t.duration, 14)
  assert.equal(t.music.filter((m) => !m.detached).length, 1)
  assert.deepEqual(
    t.music.filter((m) => m.detached).map((m) => [m.start, m.end, m.mediaOffset, m.volume]),
    [
      [0, 2, 1, 0.7],
      [2, 4, 1, 0.7],
    ],
  )
  assert.deepEqual(
    t.overlays!.map((o) => [o.start, o.end, o.mediaOffset]),
    [
      [0.5, 1.5, 1],
      [2.5, 3.5, 1],
    ],
  )
  assert.deepEqual(t.overlays![1].layer, pose())
  assert.notEqual(t.overlays![1].layer!.keys, t.overlays![0].layer!.keys)
  assert.equal(next.operations.filter((o) => o.status === 'pending').length, 1)
  assert.equal(next.transcript?.length, 2)
  const copy = next.transcript![1]
  assert.notEqual(copy.id, 'cue')
  assert.deepEqual(copy.words, p.transcript![0].words)
  assert.equal(next.operations.findLast((o) => o.kind === 'caption')!.cueId, copy.id)
  const again = pasteSelection(next, data, 14)
  assert.equal(checkProject(again.project).overlays!.length, 3)
  assert.equal(again.project.transcript!.length, 3)
  assert.equal(serialize(p), before)
  const history = appendEdit(openHistory(p, '打开'), next, '创建副本')
  const undone = restoreEdit(history, 0)!
  assert.deepEqual(undone.edited, compile(p))
  assert.deepEqual(restoreEdit(undone, 1)!.edited, t)
})

test('cue-only paste retains the output clock across speed changes, snapshots keys, and drops transcript links', () => {
  const p = project()
  const data = copySelection(p, cues('overlay', 'caption'))
  p.operations.find((o) => o.layer)!.layer!.keys![0].x = 55
  const result = pasteSelection(p, data, 4)
  assert.equal(result.selection.ids.length, 2)
  const t = checkProject(result.project)
  assert.deepEqual(
    t.captions.map((c) => [c.start, c.end]),
    [
      [0.25, 1],
      [4, 4.75],
    ],
  )
  assert.deepEqual(
    t.overlays!.map((o) => [o.start, o.end]),
    [
      [0.5, 1.5],
      [4.25, 5.25],
    ],
  )
  assert.deepEqual(t.overlays![1].layer, pose())
  assert.equal(result.project.operations.findLast((o) => o.kind === 'caption')!.cueId, undefined)
  assert.equal(result.project.transcript?.length, 1)
  assert.equal(t.duration, 12)
  assert.match(pasteConflict(t, data, 4, new Set())!, /已有画面/)
})

test('ranges and disjoint clips insert only retained media and preserve relative timing', () => {
  const p = project()
  p.operations.push(op('cut', 5, 7))
  const data = copySelection(p, [1, 4])
  const range = pasteSelection(p, data, 10)
  const t = checkProject(range.project)
  assert.deepEqual(
    t.clips.slice(-3).map((c) => [c.assetId, c.in, c.out]),
    [
      ['a', 3, 5],
      ['b', 0, 1],
      ['b', 3, 4],
    ],
  )
  assert.equal(t.overlays!.at(-1)!.mediaOffset, 1.5)
  assert.equal(t.duration, 13)
  const nonadjacent = pasteSelection(p, copySelection(p, clips(3, 0)), 3)
  assert.deepEqual(nonadjacent.project.sequence, ['a', 'b', 'a', 'c', 'b', 'c'])
  assert.equal(checkProject(nonadjacent.project).duration, 18)
})

test('an explicitly selected cue outside the shots is displaced from the first copied frame', () => {
  const p = project()
  const data = copySelection(p, { clips: [1], ids: ['caption'] })
  const result = pasteSelection(p, data, 5)
  const t = checkProject(result.project)
  assert.equal(t.captions.at(-1)!.start, 5)
  assert.equal(t.clips[result.selection.clips[0]].start, 6.75)
  assert.equal(t.duration, 16)
})

test('no partial edit on overlap, out of bounds, missing assets, disabled ops or indirect lock changes', () => {
  const p = project()
  const before = structuredClone(p)
  const group = copySelection(p, cues('caption', 'overlay'))
  assert.throws(() => pasteSelection(p, copySelection(p, cues('caption')), 0), /字幕会重叠/)
  assert.throws(() => pasteSelection(p, group, 11.5), /超出成片/)
  assert.throws(() => pasteSelection(p, copySelection(p, cues('overlay')), 1), /已有画面/)
  assert.throws(() => pasteSelection({ ...p, trackLocks: ['layer-1'] }, group, 4), /已锁定/)
  assert.throws(
    () => pasteSelection({ ...p, trackLocks: ['caption'] }, copySelection(p, clips(1)), 0),
    /已锁定/,
  )
  assert.throws(() => pasteSelection({ ...p, trackLocks: ['video'] }, copySelection(p, clips(0))), /已锁定/)
  assert.throws(
    () =>
      pasteSelection({ ...p, assets: p.assets.filter((a) => a.id !== 'sticker'), operations: [] }, group, 4),
    /视频素材|入点/,
  )
  assert.throws(() => copySelection(p, cues('fade')), /重新选择/)
  assert.throws(() => copySelection(p, clips(8)), /重新选择/)
  assert.deepEqual(p, before)
})

test('ambiguous transitions and detached-only selections do not paste onto another shot', () => {
  const p = project()
  p.operations.push(op('effect', 0, 14, { effect: 'transition', params: { style: 'fade', duration: 0.4 } }))
  const copy = copySelection(p, clips(2))
  assert.throws(() => pasteSelection(p, copy, 1.8), /转场/)
  assert.throws(() => pasteSelection(p, copy, 0), /转场/)
  assert.throws(() => copySelection(p, cues('effect')), /转场/)
  p.operations.push(op('music', 0, 4, { id: 'record', assetId: 'song', detached: true }))
  assert.throws(() => copySelection(p, cues('record')), /分离音频/)
})

test('pasting clip attributes changes only the chosen properties on all compatible shots, never their speed', () => {
  const p = project()
  const data = copySelection(p, clips(0))
  const result = pasteAttributes(p, data, clips(1, 2))
  const t = checkProject(result)
  assert.deepEqual(
    t.clips.map((c) => [c.speed, c.volume, c.zoom, c.motion]),
    [
      [2, 0.5, 2, 1.2],
      [1, 0.5, 2, 1.2],
      [1, 0.5, 2, 1.2],
    ],
  )
  assert.equal(t.duration, 12)
  assert.throws(() => pasteAttributes(p, data, { clips: [1], ids: ['caption'] }), /主轨/)
  assert.throws(() => pasteAttributes({ ...p, trackLocks: ['sound'] }, data, clips(1)), /原声轨已锁定/)
  assert.throws(() => pasteAttributes(p, data, clips(0)), /相同属性/)
})

test('animation transfer adapts to a different in-point and duration while retaining the target track and media', () => {
  const p = project()
  p.operations.push(
    op('overlay', 4, 6, {
      id: 'target',
      assetId: 'c',
      mediaOffset: 3,
      layer: {
        track: 2,
        x: 50,
        y: 50,
        scale: 10,
        opacity: 100,
        rotation: 0,
      },
    }),
  )
  const data = copySelection(p, cues('overlay'))
  const result = pasteAttributes(p, data, cues('target'))
  const target = checkProject(result).overlays!.at(-1)!
  assert.equal(target.assetId, 'c')
  assert.equal(target.layer!.track, 2)
  assert.equal(target.layer!.sticker, undefined)
  assert.equal(target.layer!.scale, 40)
  assert.deepEqual(
    target.layer!.keys!.map((k) => [k.time, k.x, k.easing]),
    [
      [3, 10, 'ease-out'],
      [5, 60, undefined],
    ],
  )
  assert.throws(() => pasteAttributes({ ...p, trackLocks: ['layer-2'] }, data, cues('target')), /锁定/)
})

test('subtitle style and music level paste leaves target content, link, timing and asset intact', () => {
  const p = project()
  p.operations.push(
    op('caption', 4, 5, { id: 'second', text: '保留', cueId: 'second-cue' }),
    op('music', 5, 6, { id: 'other', assetId: 'song', value: 0.8 }),
  )
  const next = pasteAttributes(p, copySelection(p, cues('caption')), cues('second'))
  assert.deepEqual(next.operations.at(-2), {
    ...p.operations.at(-2),
    emphasis: true,
    captionStyle: defaultCaptionStyle(),
  })
  const result = pasteAttributes(next, copySelection(p, cues('music')), cues('other'))
  assert.deepEqual(result.operations.at(-1), { ...p.operations.at(-1), value: 0.3 })
})

test('sound, motion and grading are independently selectable and respect only affected locks', () => {
  const p = project()
  const grade = { brightness: 0.25, contrast: 1.25, saturation: 1.1 }
  p.operations.push(
    op('effect', 1, 3, { id: 'grade', effect: 'color', params: grade }),
    op('effect', 0, 4, { id: 'voice', effect: 'voice', params: { gain: 5 } }),
    op('effect', 4, 14, { id: 'old', effect: 'color', params: { ...grade, brightness: 0.1 } }),
  )
  const source = copySelection(p, clips(0))
  const colors = pasteAttributes({ ...p, trackLocks: ['sound', 'video'] }, source, clips(2), ['color'])
  const target = checkProject(colors).clips[2]
  assert.equal(target.zoom, 1)
  assert.equal(target.volume, 1)
  assert.equal(target.motion, undefined)
  assert.deepEqual(
    colors.operations.filter((o) => o.effect === 'color').map((o) => [o.start, o.end, o.params?.brightness]),
    [
      [1, 3, 0.25],
      [4, 8, 0.1],
      [9.5, 12.5, 0.25],
    ],
  )
  assert.equal(colors.operations.filter((o) => o.effect === 'voice').length, 1)
  const twice = pasteAttributes(colors, source, clips(2), ['color'])
  assert.equal(twice.operations.filter((o) => o.effect === 'color').length, 3)
  const sound = pasteAttributes({ ...p, trackLocks: ['video'] }, source, clips(2), ['sound'])
  const audio = checkProject(sound).clips[2]
  assert.deepEqual([audio.zoom, audio.motion, audio.volume], [1, undefined, 0.5])
  assert.deepEqual(
    sound.operations.filter((o) => o.effect === 'voice').map((o) => [o.start, o.end]),
    [
      [0, 4],
      [8, 14],
    ],
  )
  assert.equal(sound.operations.filter((o) => o.effect === 'color').length, 2)
  const motion = pasteAttributes({ ...p, trackLocks: ['sound'] }, source, clips(2), ['motion'])
  const shot = checkProject(motion).clips[2]
  assert.deepEqual([shot.zoom, shot.motion, shot.volume], [2, 1.2, 1])
  assert.equal(motion.operations.filter((o) => o.kind === 'effect').length, 3)
  assert.throws(
    () => pasteAttributes({ ...p, trackLocks: ['effect'] }, source, clips(2), ['color']),
    /效果轨已锁定/,
  )
  assert.throws(() => pasteAttributes(p, source, clips(2), []), /至少选择/)
  assert.throws(() => pasteAttributes(p, copySelection(project(), clips(0)), clips(2), ['color']), /没有调色/)
})

test('a standalone word-edited caption pastes visible text without changing its original transcript', () => {
  const p = project()
  p.operations.push(op('cut', 0.5, 1, { cueId: 'cue', wordCut: { text: '复制', from: 0, until: 1 } }))
  const result = pasteSelection(p, copySelection(p, cues('caption')), 3)
  const inserted = result.project.operations.at(-1)!
  assert.equal(inserted.text, '制')
  assert.equal(inserted.cueId, undefined)
  assert.equal(result.project.transcript, p.transcript)
  assert.deepEqual(
    checkProject(result.project).captions.map((c) => c.text),
    ['制', '制'],
  )
})

test('a partial animation samples the inherited edge keys when transferring a split sticker', () => {
  const p = project()
  const source = p.operations.find((o) => o.layer)!
  source.mediaOffset = 1.25
  source.end = 2
  p.operations.push(
    op('overlay', 4, 6, {
      id: 'target',
      assetId: 'c',
      layer: { track: 2, x: 50, y: 50, scale: 100, rotation: 0, opacity: 100 },
    }),
  )
  const result = pasteAttributes(p, copySelection(p, cues(source.id)), cues('target'))
  const keys = checkProject(result).overlays![1].layer!.keys!
  assert.deepEqual(
    keys.map((k) => [k.time, k.x]),
    [
      [0, 31.875],
      [2, 56.875],
    ],
  )
  assert.equal(keys[0].easing, 'ease-out')
})

test('a copied LUT is retained as data on every target, with the rest of a spanning filter left in place', () => {
  const p = project()
  const cube = 'LUT_3D_SIZE 2\n' + '0 1 0\n'.repeat(8)
  p.operations.push(op('effect', 0, 4, { id: 'lut', effect: 'lut', params: { cube } }))
  const data = copySelection(p, clips(0))
  p.operations.push(
    op('effect', 3, 12, { id: 'oldLut', effect: 'lut', params: { cube: cube.replaceAll('0 1 0', '1 0 1') } }),
  )
  const result = pasteAttributes(p, data, clips(1), ['color'])
  const lut = result.operations.filter((o) => o.effect === 'lut')
  assert.deepEqual(
    lut.map((o) => [o.start, o.end, o.params!.cube === cube]),
    [
      [0, 4, true],
      [3, 4, false],
      [8, 12, false],
      [4, 8, true],
    ],
  )
  assert.equal(checkProject(result).duration, 12)
})
