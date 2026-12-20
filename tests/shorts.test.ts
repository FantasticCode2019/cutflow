import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, checkProject, editSnapshot, serialize } from '../src/core/document'
import { priorSteps, restoreSteps } from '../src/core/history'
import { defaultChannel, mixGain } from '../src/core/mixer'
import { createShortVersions, shortsRequest } from '../src/core/shorts'
import { captionOps } from '../src/core/transcript'
import type { Asset, Operation, Project } from '../src/core/types'

const options = { count: 3, seconds: 5 }
function project(): Project {
  const video: Asset = {
    id: 'private-video',
    name: 'private-camera',
    kind: 'video',
    url: '',
    path: '/private-video.mp4',
    duration: 16,
    width: 1280,
    height: 720,
    fps: 30,
    hasAudio: true,
  }
  const transcript = ['导入', '语音', '示范', '配乐', '剪辑', '调色', '导出', '结束'].map((text, i) => ({
    id: 'private-line-' + i,
    start: i * 2,
    end: i * 2 + 2,
    text,
    speaker: 'private-person',
  }))
  return {
    ...blank(),
    name: 'private-project',
    sequence: [video.id],
    assets: [video],
    transcript,
    operations: captionOps(transcript),
  }
}
const choice = (first: number, last = first) => ({
  first,
  last,
  title: '标题' + first,
  reason: '展示关键操作',
})
const cut = (start: number, end: number): Operation => ({
  kind: 'cut',
  start,
  end,
  status: 'applied',
  id: 'cut-' + start,
})

test('shorts share only whole visible sentences in edited seconds, never file metadata or hidden speech', () => {
  const p = project()
  p.operations[3].status = 'disabled'
  p.operations[4].status = 'pending'
  p.operations.push(
    cut(0, 2),
    cut(4, 5),
    { kind: 'speed', id: 'faster', start: 2, end: 4, status: 'applied', value: 2 },
    { kind: 'caption', id: 'manual', start: 2, end: 3, status: 'applied', text: 'private-manual' },
  )
  const { payload, decode } = shortsRequest(p, { ...options, seconds: 12, prompt: '  分段  ' })
  assert.equal(payload.prompt, '分段')
  assert.deepEqual(payload.lines, [
    { id: 0, text: '语音', start: 0, end: 1 },
    { id: 1, text: '调色', start: 6, end: 8 },
    { id: 2, text: '导出', start: 8, end: 10 },
    { id: 3, text: '结束', start: 10, end: 12 },
  ])
  assert.doesNotMatch(JSON.stringify(payload), /private|示范|配乐|剪辑|导入/)
  assert.throws(() => decode({ shorts: [choice(0, 1)] }), /隐藏/)
  const picks = decode({ shorts: [choice(1, 2), choice(0)] })
  assert.deepEqual(
    picks.map((pick) => [pick.start, pick.end, pick.outputStart, pick.outputEnd, pick.text]),
    [
      [10, 14, 6, 10, '调色\n导出'],
      [2, 4, 0, 1, '语音'],
    ],
  )
})

test('shorts reject invalid settings and never silently truncate a transcript', () => {
  const p = project()
  for (const count of [NaN, 0, 1.1, 11]) assert.throws(() => shortsRequest(p, { ...options, count }), /数量/)
  for (const seconds of [Infinity, 0, 4.9, 181])
    assert.throws(() => shortsRequest(p, { ...options, seconds }), /时长/)
  assert.throws(() => shortsRequest(p, { ...options, prompt: 'a'.repeat(501) }), /500/)
  assert.throws(() => shortsRequest({ ...p, transcript: [] }, options), /逐字稿/)
  assert.throws(() => shortsRequest({ ...p, operations: [cut(0, 16)] }, options), /完整/)
  p.transcript![0].text = 'a'.repeat(320000)
  assert.throws(() => shortsRequest(p, options), /过长/)
})

test('shorts reject fabricated ranges, duplicate text and titles, over-budget pauses and malformed replies', () => {
  const p = project()
  p.transcript![3].text = '导 入。'
  const { decode } = shortsRequest(p, options)
  for (const raw of [null, [], {}, { shorts: [] }, { shorts: '演示' }, { shorts: [choice(1)], fake: true }])
    assert.throws(() => decode(raw))
  for (const invalid of [
    null,
    choice(-1),
    choice(0, 8),
    choice(3, 2),
    choice(2.5),
    choice(0, 2),
    { ...choice(0), extra: 'unknown' },
    { ...choice(0), first: '0' },
    { ...choice(0), title: ' ' },
    { ...choice(0), title: 'a'.repeat(31) },
    { ...choice(0), title: '\u202e标题' },
    { ...choice(0), reason: '两\n行' },
    { ...choice(0), reason: 'a'.repeat(201) },
  ])
    assert.throws(() => decode({ shorts: [choice(6), invalid] }))
  assert.throws(() => decode({ shorts: [choice(0), choice(3)] }), /重复/)
  assert.throws(() => decode({ shorts: [choice(0), { ...choice(1), title: '标题０' }] }), /重复/)
  assert.throws(() => decode({ shorts: [choice(0, 1), choice(1, 2)] }), /重叠/)
  assert.throws(() => decode({ shorts: [0, 1, 2, 4].map((n) => choice(n)) }), /1 至 3/)
  const spaced = shortsRequest({ ...p, transcript: [p.transcript![0], p.transcript![4]] }, options)
  assert.throws(() => spaced.decode({ shorts: [choice(0, 1)] }), /停顿/)
})

test('independent variants retain cuts, speed, caption edits, locked original, and undo after project reload', () => {
  const p = project()
  p.fps = 29.97
  p.trackLocks = ['video']
  p.operations.push(cut(2, 4), { id: 'speed', kind: 'speed', status: 'applied', start: 4, end: 8, value: 2 })
  p.operations[2].text = '校正后的字幕'
  p.operations[2].emphasis = true
  p.versions = [{ ...structuredClone(editSnapshot(p)), id: 'old', name: '已保存' }]
  const before = structuredClone(p)
  const picks = shortsRequest(p, options).decode({ shorts: [choice(0, 2), choice(3, 4)] })
  const additions = createShortVersions(p, picks)
  assert.deepEqual(p, before)
  assert.equal(additions.length, 2)
  assert.notEqual(additions[0].id, additions[1].id)
  assert.deepEqual(
    additions.map((v) => v.name),
    ['标题0', '标题3'],
  )
  const first = checkProject({ ...p, ...editSnapshot(additions[0]) })
  assert.equal(first.duration, 4)
  assert.deepEqual(
    first.captions.map((c) => c.text),
    ['导入', '校正后的字幕', '配乐'],
  )
  assert.equal(first.captions[1].emphasis, true)
  assert.equal(first.clips.at(-1)?.speed, 2)
  assert.equal(first.fps, 29.97)
  const second = checkProject({ ...p, ...editSnapshot(additions[1]) })
  assert.equal(second.duration, 4)
  assert.equal(second.clips[0].in, 8)
  assert.deepEqual(
    second.captions.map((c) => c.text),
    ['剪辑', '调色'],
  )
  const updated = { ...p, revision: 1, versions: [...p.versions, ...additions] }
  assert.equal(checkProject(updated).duration, 12)
  const saved = JSON.parse(serialize(updated))
  assert.equal(saved.versions.length, 3)
  const rows = priorSteps([
    { project: p, action: '旧版' },
    { project: updated, action: '添加短片' },
  ])
  const restored = restoreSteps(rows, updated, new Map(p.assets.map((a) => [a.id, a.id])))
  assert.equal(restored[0].project.versions?.length, 1)
  additions[0].operations[0].text = '独立编辑'
  assert.equal(additions[1].operations[0].text, '导入')
  assert.deepEqual(p, before)
})

test('reviewed picks revalidate timing, text, duplicate selection and the actual remaining variant capacity', () => {
  const p = project()
  p.versions = Array.from({ length: 29 }, (_, i) => ({
    ...editSnapshot(p),
    id: String(i),
    name: '原方案' + i,
  }))
  const [a, b] = shortsRequest(p, options).decode({ shorts: [choice(0), choice(1)] })
  assert.throws(() => createShortVersions(p, []), /勾选/)
  assert.throws(() => createShortVersions(p, [a, b]), /30/)
  assert.equal(createShortVersions(p, [b]).length, 1)
  p.versions = []
  assert.throws(() => createShortVersions(p, [a, a]), /重叠/)
  assert.throws(() => createShortVersions(p, [{ ...a, start: 0.5 }]), /编号/)
  assert.throws(() => createShortVersions(p, [{ ...a, outputEnd: 2.2 }]), /变化/)
  assert.throws(() => createShortVersions(p, [{ ...a, text: '无对应原文' }]), /变化/)
  p.operations.push(cut(0, 2))
  assert.throws(() => createShortVersions(p, [b]), /变化/)
})

test('independent variants preserve song phase, overlays and all 64 automation points', () => {
  const p = project()
  const video = p.assets[0]
  p.assets.push(
    { ...video, kind: 'audio', id: 'song', duration: 3 },
    { ...video, id: 'broll', duration: 9 },
    { ...video, id: 'expired', duration: 2 },
  )
  p.operations.push(
    { kind: 'music', assetId: 'song', mediaOffset: 1, id: 'music', status: 'applied', start: 0, end: 16 },
    { kind: 'overlay', assetId: 'broll', mediaOffset: 1, id: 'view', status: 'applied', start: 1, end: 16 },
    { kind: 'overlay', assetId: 'expired', id: 'old', status: 'applied', start: 0, end: 6 },
  )
  const keys = Array.from({ length: 64 }, (_, i) => ({ time: 4.01 + i / 16, gain: i / 64 }))
  p.mixer = {
    music: { ...defaultChannel(), keys },
    sound: {
      ...defaultChannel(),
      keys: [
        { time: 0, gain: 0 },
        { time: 16, gain: 1 },
      ],
    },
  }
  const picks = shortsRequest(p, options).decode({ shorts: [choice(2, 3)] })
  const [edit] = createShortVersions(p, picks)
  const short = checkProject({ ...p, ...editSnapshot(edit) })
  assert.equal(short.music[0].mediaOffset, 2)
  assert.equal(short.overlays?.length, 1)
  assert.equal(short.overlays?.[0].mediaOffset, 4)
  assert.equal(short.mixer?.music?.keys.length, 64)
  for (const bus of ['sound', 'music'] as const)
    for (const seconds of [0, 0.5, 1.25, 3, 4])
      assert(Math.abs(mixGain(short.mixer, bus, seconds) - mixGain(p.mixer, bus, seconds + 4)) < 1e-8)
})

test('shorts preserve a complete crossfade and reject a boundary that would change it', () => {
  const p = project()
  p.operations.push(
    { id: 'split', kind: 'split', start: 8, end: 8, status: 'applied' },
    {
      id: 'fade',
      kind: 'effect',
      effect: 'transition',
      params: { duration: 0.5, style: 'dissolve' },
      start: 0,
      end: 16,
      status: 'applied',
    },
  )
  const { decode } = shortsRequest(p, options)
  const whole = decode({ shorts: [choice(3, 4)] })
  const [edit] = createShortVersions(p, whole)
  const result = checkProject({ ...p, ...editSnapshot(edit) })
  assert.equal(result.duration, 3.5)
  assert.equal(result.transitions?.[0].duration, 0.5)
  assert.throws(() => decode({ shorts: [choice(3), choice(4)] }), /重叠/)
  const unsafe = decode({ shorts: [choice(3)] })
  assert.throws(() => createShortVersions(p, unsafe), /转场/)
})
