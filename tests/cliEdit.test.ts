import assert from 'node:assert/strict'
import { test } from 'node:test'
import { editProject, resolveAsset } from '../src/cli/edit'
import { CliError } from '../src/cli/io'
import { blank, checkProject } from '../src/core/document'
import { withTranscript } from '../src/core/scriptEdits'
import type { Asset, Project } from '../src/core/types'

const video: Asset = {
  id: 'v',
  path: 'intro.mp4',
  name: 'intro.mp4',
  kind: 'video',
  width: 1280,
  height: 720,
  duration: 10,
  fps: 25,
  url: '',
  hasAudio: true,
}
const p: Project = {
  ...blank(),
  fps: 25,
  revision: 4,
  assets: [
    video,
    { ...video, id: 'a', name: 'rain.wav', kind: 'audio' },
    { ...video, id: 'b', name: 'outro.mp4' },
  ],
  sequence: ['v'],
}
const layer = {
  track: 1,
  x: 50,
  y: 50,
  scale: 75,
  rotation: 0,
  opacity: 100,
  keys: [
    { time: 0, x: 25, y: 25, easing: 'hold' },
    { time: 1, x: 75, y: 75 },
  ],
}
const cut = { kind: 'cut', id: 'intro', start: 0, end: 2 }
const title = { kind: 'caption', id: 'title', start: 4, end: 6, text: '开场', emphasis: true }
const split = { kind: 'split', start: 4 }
const transition = { kind: 'effect', effect: 'transition', start: 0, end: 10, params: { duration: 0.4 } }
const screen = { kind: 'overlay', assetId: '@3', layer, start: 0, end: 5, mediaOffset: 0.5 }
const talk: Project = {
  ...p,
  ...withTranscript(p, [
    {
      id: 'q1',
      start: 1,
      end: 4,
      text: 'we uh like it',
      words: [
        { text: 'we', start: 0, end: 0.5 },
        { text: 'uh', start: 0.65, end: 0.85 },
        { text: 'like', start: 1, end: 2 },
        { text: 'it', start: 2, end: 3 },
      ],
    },
    { id: 'q2', start: 6, end: 8, text: 'OK' },
  ]),
}

test('CLI steps anchor to the original sequence and opt in to the current output clock', () => {
  const next = editProject(p, [
    cut,
    { kind: 'speed', start: 2, end: 6, value: 2 },
    { ...title, clock: 'output', start: 1, end: 2 },
    { kind: 'command', text: '在这里分割', at: 3 },
    { kind: 'command', text: '剪掉开头 1 秒' },
    { kind: 'volume', clock: 'output', start: 0, end: 1, value: 0.25 },
  ])
  const t = checkProject(next)
  assert.equal(next.revision, 4)
  assert.equal(t.duration, 5)
  assert.equal(t.clips[0].volume, 0.25)
  assert.deepEqual(t.captions, [{ id: 'title', start: 0, end: 1, text: '开场', emphasis: true }])
  assert.deepEqual(
    next.operations.map((o) => [o.start, o.end]),
    [
      [0, 2],
      [2, 6],
      [4, 6],
      [7, 7],
      [2, 4],
      [4, 6],
    ],
  )
  assert(next.operations.every((o) => o.status === 'applied'))
  assert.deepEqual(p.operations, [])
})

test('reference resolution supports IDs, unique names, and one-based asset ordinals', () => {
  assert.equal(resolveAsset(p, 'a'), p.assets[1])
  assert.equal(resolveAsset(p, '@2'), p.assets[1])
  assert.equal(resolveAsset(p, 'outro.mp4'), p.assets[2])
  for (const name of ['@0', '@4', 'missing', '']) assert.throws(() => resolveAsset(p, name))
  assert.throws(
    () => resolveAsset({ ...p, assets: [...p.assets, { ...video, id: 'other' }] }, video.name),
    /同名/,
  )
  const next = editProject(p, [
    screen,
    { kind: 'music', assetId: 'rain.wav', start: 0, end: 9, value: 0.4, mediaOffset: 2 },
    { kind: 'effect', effect: 'pip', assetId: 'b', start: 0, end: 4, params: { width: 44 } },
  ])
  const t = checkProject(next)
  assert.equal(t.music[0].volume, 0.4)
  assert.equal(t.music[0].mediaOffset, 2)
  assert.equal(t.overlays?.[0].assetId, 'b')
  assert.equal(t.overlays?.[0].layer?.keys?.[0].easing, 'hold')
  assert.notEqual(next.operations[0].layer, layer)
  assert.equal(t.effects?.[0].params?.width, 44)
  assert.equal(t.effects?.[0].params?.opacity, 100)
  assert.throws(() => editProject(next, [screen]), /已有画面/)
})

test('CLI effects use shared defaults and protect transition timing', () => {
  const next = editProject(p, [
    split,
    transition,
    { kind: 'zoom', value: 1.5, start: 0, end: 1 },
    { kind: 'motion', value: 1.1, start: 1, end: 2 },
    { kind: 'fade', start: 8, end: 9 },
  ])
  const t = checkProject(next)
  assert.equal(t.transitions?.[0].style, 'dissolve')
  assert.equal(t.duration, 9.6)
  assert.equal(t.clips[0].zoom, 1.5)
  assert.equal(t.clips[1].motion, 1.1)
  assert.equal(t.fades?.length, 1)
  assert.throws(() => editProject(p, [transition]), /切点/)
  assert.throws(() => editProject(next, [{ kind: 'cut', clock: 'output', start: 3.7, end: 3.9 }]), /转场/)
  assert.throws(() => editProject(p, [{ kind: 'effect', effect: 'duck', start: 0, end: 10 }]), /配乐/)
  assert.throws(() => editProject(p, [{ kind: 'effect', effect: 'loudness', start: 1, end: 10 }]), /全片/)
})

test('named operations can be disabled, re-enabled and removed without changing the saved source', () => {
  const original = editProject(p, [title, cut])
  const restored = editProject(original, [{ kind: 'disable', id: 'intro' }])
  const redone = editProject(restored, [
    { kind: 'enable', id: 'intro' },
    { kind: 'remove', id: 'title' },
  ])
  assert.equal(checkProject(original).captions[0].start, 2)
  assert.equal(checkProject(restored).captions[0].start, 4)
  assert.equal(checkProject(redone).duration, 8)
  assert.equal(checkProject(redone).captions.length, 0)
  assert.throws(() => editProject(original, [cut]), /重复编号/)
  assert.throws(() => editProject(original, [{ kind: 'remove', id: 'missing' }]), /找不到/)
})

test('step errors identify the failing input and leave the entire project untouched', () => {
  const original = editProject(p, [title])
  const copy = structuredClone(original)
  for (const step of [
    null,
    1,
    [],
    {},
    { kind: 'toString' },
    { kind: '__proto__' },
    { ...split, end: 5 },
    { ...cut, clock: 'fps' },
    { ...cut, status: 'pending' },
    { ...cut, text: 'ignored' },
    { ...cut, start: '0' },
    { ...cut, start: -1 },
    { ...cut, end: NaN },
    { ...cut, end: 11, clock: 'output' },
    { ...cut, end: 9.97 },
    { kind: 'speed', start: 1, end: 2, value: '2' },
    { kind: 'music', assetId: 'v', start: 0, end: 3 },
    { kind: 'command', text: '在这里分割', at: 11 },
    { ...screen, layer: { ...layer, foo: true } },
    { ...screen, layer: { ...layer, keys: [{ time: 0, x: 50, y: 50, foo: 2 }] } },
    { ...transition, params: { duration: 50 } },
    { ...transition, params: { duration: {} } },
    { ...transition, params: { unknown: 1 } },
    { ...transition, params: JSON.parse('{"__proto__":0}') },
  ]) {
    assert.throws(
      () => editProject(original, [{ kind: 'disable', id: 'title' }, step]),
      (e: unknown) => e instanceof CliError && e.exit === 2 && e.message.includes('第 2 步'),
    )
    assert.deepEqual(original, copy)
  }
  for (const steps of [{}, [], null]) assert.throws(() => editProject(p, steps), /数组/)
  assert.equal(checkProject(editProject(p, [{ ...cut, end: 9.96 }])).clips.length, 1)
})

test('track locks reject direct changes and indirect retiming, including temporary violations', () => {
  const locked: Project = { ...editProject(p, [title]), trackLocks: ['caption'] }
  assert.throws(() => editProject(locked, [cut, { kind: 'remove', id: 'intro' }]), /第 1 步.*字幕轨已锁定/)
  assert.throws(() => editProject(locked, [{ kind: 'remove', id: 'title' }]), /字幕轨已锁定/)
  assert.throws(() => editProject({ ...p, trackLocks: ['layer-1'] }, [screen]), /已锁定/)
  assert.throws(
    () => editProject({ ...p, trackLocks: ['sound'] }, [{ kind: 'command', text: '剪掉开头 1 秒' }]),
    /已锁定/,
  )
})

test('transcript commands use exact word and cue anchors and keep the original transcript', () => {
  const word = { kind: 'cut-words', cueId: 'q1', first: 2 }
  const next = editProject(talk, [word])
  assert.equal(next.transcript?.[0].text, 'we uh like it')
  assert.equal(checkProject(next).captions[0].text, 'we like it')
  assert.equal(checkProject(next).duration, 9.8)
  const more = editProject(talk, [{ ...word, last: 3, start: 1.5, end: 3 }])
  assert.equal(checkProject(more).captions[0].text, 'we it')
  assert.equal(checkProject(editProject(talk, [{ kind: 'cut-lines', cueIds: ['q1'] }])).duration, 7)
  assert.equal(checkProject(editProject(talk, [{ kind: 'keep-lines', cueIds: ['q1', 'q2'] }])).duration, 5)
  for (const step of [
    { ...word, first: 0 },
    { ...word, first: 5 },
    { ...word, cueId: 'q2' },
    { ...word, start: 1 },
    { kind: 'cut-lines', cueIds: ['q1', 'q1'] },
    { kind: 'keep-lines', cueIds: ['q1', 'missing'] },
  ]) {
    assert.throws(() => editProject(talk, [step]), /第 1 步/)
  }
})

test('frame trims and restores use the project clock and exact speed-adjusted source time', () => {
  const speed = { kind: 'speed', start: 0, end: 10, value: 2 }
  const trimmed = editProject(p, [
    speed,
    { kind: 'trim', clip: 1, edge: 'start', frames: 10 },
    { kind: 'trim', clip: 1, edge: 'end', frames: 5 },
  ])
  const t = checkProject(trimmed)
  assert.equal(t.clips[0].in, 0.8)
  assert.equal(t.clips[0].out, 9.6)
  const restored = editProject(trimmed, [
    { kind: 'extend', clip: 1, edge: 'start', frames: 10 },
    { kind: 'extend', clip: 1, edge: 'end', frames: 5 },
  ])
  assert.equal(checkProject(restored).duration, 5)
  const ntsc = editProject({ ...p, fps: 29.97 }, [{ kind: 'trim', clip: 1, edge: 'start', frames: 30 }])
  assert(Math.abs(checkProject(ntsc).clips[0].in - 1.001) < 1e-10)
  const edit = { kind: 'roll', clip: 1, edge: 'end', frames: 5 }
  const shifted = editProject(p, [split, edit])
  assert.equal(checkProject(shifted).duration, 10)
  assert.equal(checkProject(shifted).clips[0].out, 4.2)
  const back = editProject(shifted, [{ ...edit, clip: 2, edge: 'start', frames: -5 }])
  assert.equal(checkProject(back).clips[0].out, 4)
})

test('CLI main-track insertion and moves follow visible clip indices, remapping related edits', () => {
  const insert = { kind: 'insert', assetId: '@3', before: 1 }
  const first = editProject(p, [title, insert])
  assert.deepEqual(first.sequence, ['b', 'v'])
  assert.equal(checkProject(first).captions[0].start, 14)
  const moved = editProject(first, [{ kind: 'move', clips: [1], before: 3 }])
  assert.deepEqual(moved.sequence, ['v', 'b'])
  assert.equal(checkProject(moved).captions[0].start, 4)
  const inTime = editProject(moved, [{ kind: 'insert', assetId: 'intro.mp4', at: 2 }])
  assert.equal(checkProject(inTime).duration, 30)
  assert.equal(checkProject(inTime).captions[0].start, 14)
  const shifted = editProject(moved, [{ kind: 'move', ids: ['title'], frames: -25 }])
  assert.equal(checkProject(shifted).captions[0].start, 3)
  const grouped = editProject(moved, [{ kind: 'move', clips: [1], before: 3, ids: ['title'] }])
  assert.equal(checkProject(grouped).captions[0].start, 14)
})

test('CLI clip edit validation prevents silent rounding, mixed coordinate systems and clipped edits', () => {
  const trim = { kind: 'trim', clip: 1, edge: 'end', frames: 10 }
  for (const step of [
    { ...trim, clip: 0 },
    { ...trim, edge: 'x' },
    { ...trim, frames: 250 },
    { ...trim, frames: 0.5 },
    { ...trim, frames: -1 },
    { ...trim, kind: 'extend' },
    { ...trim, kind: 'roll' },
    { kind: 'move', clips: [1, 1], before: 2 },
    { kind: 'move', ids: ['title'], before: 2 },
    { kind: 'move', clips: [1], frames: 3 },
    { kind: 'insert', assetId: '@3', before: 1, at: 2 },
    { kind: 'insert', assetId: 'a', before: 2 },
  ]) {
    assert.throws(() => editProject(p, [step]), /第 1 步/)
  }
  assert.throws(
    () => editProject({ ...p, trackLocks: ['video'] }, [{ kind: 'insert', assetId: '@3', before: 1 }]),
    /已锁定/,
  )
})
