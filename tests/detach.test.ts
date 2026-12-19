import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { checkDetach, detachAudio, recordingGain, recordingsByClip } from '../src/core/detach'
import { blank, checkProject, serialize } from '../src/core/document'
import { toRecipe } from '../src/core/interchange'
import { insertClip, moveClip } from '../src/core/rearrange'
import type { Asset, Operation, Project } from '../src/core/types'
import { extractAudio } from '../src/desktop/detach'
import { binary, probe, render } from '../src/desktop/media'

const video: Asset = {
  id: 'a',
  name: 'a',
  path: 'a.mp4',
  kind: 'video',
  hasAudio: true,
  url: '',
  fps: 30,
  width: 160,
  height: 90,
  duration: 4,
}
const audio: Asset = { ...video, id: 'b', kind: 'audio', path: 'b.flac' }
const project: Project = { ...blank(), sequence: [video.id], assets: [video] }
const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])

test('detach checks the active selection, audio and overlap before muting', () => {
  const original = structuredClone(project)
  const t = checkProject(project)
  const clip = t.clips[0]
  assert.equal(checkDetach(project, t, clip), video)
  assert.throws(() => checkDetach(project, t, { ...clip, in: 1 }), /重新选择/)
  assert.throws(() => checkDetach(project, t, { ...clip, volume: 0 }), /静音/)
  assert.throws(() => checkDetach({ ...project, assets: [{ ...video, hasAudio: false }] }, t, clip), /原声/)
  assert.throws(() => detachAudio(project, t, clip, { ...audio, duration: 3 }), /时长/)
  const fastProject: Project = {
    ...project,
    operations: [{ id: 's', kind: 'speed', value: 2, start: 0, end: 4, status: 'applied' }],
  }
  const fast = checkProject(fastProject)
  assert.equal(detachAudio(fastProject, fast, fast.clips[0], audio)[1].end, 4)
  const crossed: Project = {
    ...project,
    sequence: ['a', 'a', 'a'],
    operations: [
      {
        id: 'x',
        kind: 'effect',
        effect: 'transition',
        params: { style: 'fade', duration: 0.5 },
        start: 0,
        end: 5,
        status: 'applied',
      },
    ],
  }
  const mix = checkProject(crossed)
  for (const shot of mix.clips) assert.equal(checkDetach(crossed, mix, shot), video)
  for (const i of [0, 1]) {
    const once = {
      ...crossed,
      assets: [video, audio],
      operations: [...crossed.operations, ...detachAudio(crossed, mix, mix.clips[i], audio)],
    }
    const t = checkProject(once)
    assert.throws(() => checkDetach(once, t, t.clips[i]), /已分离/)
    const both = detachAudio(once, t, t.clips[1 - i], audio)
    assert.equal(checkProject({ ...once, operations: [...once.operations, ...both] }).music.length, 2)
  }
  assert.deepEqual(project, original)
})

test('detached full-file audio and still images require v2 and cannot silently flatten into editable JSON', () => {
  const t = checkProject(project)
  const operations = detachAudio(project, t, t.clips[0], audio)
  const separated = { ...project, assets: [video, audio], operations }
  assert.equal(checkProject(separated).music[0].start, 0)
  assert.equal(JSON.parse(serialize(separated)).version, 2)
  assert.throws(() => toRecipe(separated), /音画分离.*合成工程/)
  assert.equal(
    JSON.parse(serialize({ ...project, assets: [{ ...video, still: true, hasAudio: false }] })).version,
    2,
  )
})

function separated(...extra: Operation[]): Project {
  const t = checkProject(project)
  return {
    ...project,
    assets: [video, audio],
    operations: [...detachAudio(project, t, t.clips[0], audio), ...extra],
  }
}

function segments(p: Project) {
  return checkProject(p)
    .music.filter((m) => m.detached)
    .map((m) => [m.start, m.end, m.mediaOffset])
}

const cut: Operation = { id: 'cut', kind: 'cut', start: 1, end: 2, status: 'applied' }

test('detached fragments follow retained source samples through cuts, moves and repeated insertions', () => {
  const p = separated(cut)
  assert.deepEqual(segments(p), [
    [0, 1, 0],
    [1, 3, 2],
  ])
  assert.deepEqual(
    checkProject(p).music.map((m) => m.id),
    [p.operations[1].id, p.operations[1].id],
  )
  assert.deepEqual(segments(moveClip(p, 1, 0)!.project), [
    [0, 2, 2],
    [2, 3, 0],
  ])
  const inserted = insertClip(p, video.id, { time: 1.5 }).project
  assert.deepEqual(segments(inserted), [
    [0, 1, 0],
    [1, 1.5, 2],
    [5.5, 7, 2.5],
  ])
  const timeline = checkProject(inserted)
  assert.equal(checkDetach(inserted, timeline, timeline.clips[2]), video)
  const next = detachAudio(inserted, timeline, timeline.clips[2], audio)
  assert.deepEqual(
    segments({ ...inserted, operations: [...inserted.operations, ...next] }).at(-1),
    [1.5, 5.5, 0],
  )
  assert.deepEqual(segments(separated({ ...cut, start: 0 })), [[0, 2, 2]])
})

test('visual changes keep audio continuous and a short recording never loops after an insertion', () => {
  const p = separated(
    { ...cut, kind: 'zoom', value: 1.5 },
    { ...cut, id: 'bed', kind: 'music', assetId: 'b' },
  )
  assert.deepEqual(segments(p), [[0, 4, 0]])
  assert.equal(checkProject(p).music.length, 2)
  p.operations[1].mediaOffset = 3
  assert.deepEqual(segments(p), [[0, 1, 3]])
  assert.deepEqual(segments(insertClip(p, video.id, { time: 1.5 }).project), [[0, 1, 3]])
})

test('tempo changes scale recording playback but keep every source offset, including a partial trim', () => {
  for (const value of [0.25, 0.5, 1.5, 2, 4]) {
    const speed: Operation = { ...cut, id: 'speed', kind: 'speed', value }
    const t = checkProject(separated(speed))
    assert.deepEqual(
      t.music.map((m) => [m.mediaOffset, m.sourceStart, m.speed, m.start]),
      [
        [0, 0, 1, 0],
        [1, 1, value, 1],
        [2, 2, 1, 1 + 1 / value],
      ],
    )
    const trimmed = separated(speed)
    trimmed.operations[1].start = 1.25
    trimmed.operations[1].end = 1.75
    trimmed.operations[1].mediaOffset = 3.75
    const [m] = checkProject(trimmed).music
    assert.ok(Math.abs(m.start - (1 + 0.25 / value)) < 1e-8)
    assert.ok(Math.abs(m.end - (1 + 0.5 / value)) < 1e-8)
    assert.deepEqual(segments(separated(cut, speed)), [
      [0, 1, 0],
      [1, 3, 2],
    ])
  }
})

const transition: Operation = {
  ...cut,
  id: 'x',
  kind: 'effect',
  effect: 'transition',
  params: { style: 'fade', duration: 0.5 },
  start: 0,
  end: 4,
}

test('split recordings crossfade once, keep independent gains and follow reordered mixed speeds', () => {
  const p = separated(
    { ...cut, id: 'split', kind: 'split', start: 2 },
    { ...cut, id: 'fast', kind: 'speed', start: 0, value: 2 },
    { ...cut, id: 'slow', kind: 'speed', start: 2, end: 4, value: 0.5 },
    transition,
  )
  p.operations[1].value = 0.6
  const t = checkProject(p)
  const [a, b] = t.music
  assert.equal(a.id, b.id)
  assert.deepEqual(segments(p), [
    [0, 1, 0],
    [0.5, 4.5, 2],
  ])
  assert.equal(recordingGain(t, a, 0.25), 0.6)
  assert.equal(recordingGain(t, a, 0.75), 0.3)
  assert.equal(recordingGain(t, b, 0.75), 0.3)
  assert.equal(recordingGain(t, a, 1), 0)
  assert.equal(recordingGain(t, b, 1), 0.6)
  const moved = moveClip(p, 1, 0)!.project
  assert.deepEqual(segments(moved), [
    [0, 4, 2],
    [3.5, 4.5, 0],
  ])
  assert.deepEqual(
    checkProject(moved).music.map((m) => m.speed),
    [0.5, 2],
  )
  p.operations.push({ ...p.operations[1], id: 'duplicate', start: 1.75, end: 2.25 })
  assert.throws(() => checkProject(p), /多条分离音轨/)
})

test('an incoming shot may start before the outgoing shot’s final speed change', () => {
  const t = checkProject(
    separated(cut, { ...cut, id: 'tail', kind: 'speed', value: 2, start: 0.75, end: 1 }, transition),
  )
  const sections = recordingsByClip(t)
  assert.ok(t.music[1].start > t.music[2].start)
  assert.deepEqual(
    [...sections.values()].map((parts) => parts.map((part) => part.mediaOffset)),
    [[0], [0.75], [2]],
  )
  assert.ok(recordingGain(t, t.music[1], 0.8) < 0.3)
  assert.ok(recordingGain(t, t.music[2], 0.8) > 0.7)
})

test('restoring source volume or re-enabling an old batch cannot duplicate a recording', () => {
  const p = separated({ ...cut, kind: 'volume', value: 1, start: 0, end: 4 })
  const t = checkProject(p)
  assert.throws(() => checkDetach(p, t, t.clips[0]), /已分离音频/)
  const duplicate = separated().operations
  p.operations.push(...duplicate)
  assert.throws(() => checkProject(p), /多条分离音轨/)
  for (const op of p.operations.slice(0, 2)) op.status = 'disabled'
  assert.deepEqual(segments(p), [[0, 4, 0]])
})

test('FLAC preserves delayed PCM, fills the short tail and realigns a repeated, trimmed shot', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 分离-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const signal = AbortSignal.timeout(30_000)
  const file = join(dir, '有延时.mov')
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=red:s=160x90:r=30:d=4',
    '-itsoffset',
    '0.5',
    '-f',
    'lavfi',
    '-i',
    'sine=d=2:r=44100',
    '-c:v',
    'libx264',
    '-c:a',
    'pcm_s16le',
    file,
  )
  const asset = await probe(file)
  const [out, copy] = await Promise.all([extractAudio(asset, dir, signal), extractAudio(asset, dir, signal)])
  assert.equal(dirname(out), dir)
  assert.notEqual(out, copy)
  assert.deepEqual((await readdir(dir)).sort(), [file, out, copy].map((f) => basename(f)).sort())
  const detached = await probe(out)
  assert.equal(detached.duration, 4)
  const pcm = (path: string) => ff('-i', path, '-map', '0:a:0', '-f', 's16le', '-')
  const samples = pcm(out)
  assert.equal(samples.length, 4 * 44100 * 2)
  assert.ok(samples.subarray(0, 44100).every((x) => x === 0))
  assert.ok(samples.subarray(44100, 44100 * 5).equals(pcm(file)))
  assert.ok(samples.subarray(44100 * 5).every((x) => x === 0))

  const p: Project = {
    ...blank(),
    assets: [asset],
    sequence: [asset.id, asset.id],
    ranges: [
      { in: 3, out: 4 },
      { in: 0.25, out: 3.25 },
    ],
    operations: [{ id: 'v', kind: 'volume', start: 1, end: 4, value: 0.6, status: 'applied' }],
  }
  const timeline = checkProject(p)
  const ops = detachAudio(p, timeline, timeline.clips[1], detached)
  assert.equal(ops.length, 2)
  assert.ok(ops[0].batchId && ops[0].batchId === ops[1].batchId)
  assert.equal(ops[1].detached, true)
  const changed = { ...p, assets: [asset, detached], operations: [...p.operations, ...ops] }
  const result = checkProject(changed)
  assert.deepEqual(
    result.clips.map((c) => c.volume),
    [1, 0],
  )
  assert.deepEqual(result.music, [
    {
      id: ops[1].id,
      detached: true,
      assetId: detached.id,
      start: 1,
      end: 4,
      volume: 0.6,
      mediaOffset: 0.25,
      sourceStart: 1,
      speed: 1,
    },
  ])
  const dest = join(dir, 'result.mp4')
  await render(changed, result, dest, { width: 160, height: 90 }, {}, () => {}, signal)
  const sound = ff('-i', dest, '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
  function peak(time: number) {
    let max = 0
    for (let i = time * 8000; i < time * 8000 + 400; i++)
      max = Math.max(max, Math.abs(sound.readInt16LE(i * 2)))
    return max
  }
  assert.ok(peak(1.15) < 10 && peak(1.35) > 1000)
  assert.ok(peak(3.15) > 1000 && peak(3.35) < 10)

  // Remove the entire tone, then move the trailing silent shot to the head.
  // Offsets measured in edited time would bring back part of the deleted tone.
  const censored: Project = {
    ...changed,
    operations: [...changed.operations, { ...cut, start: 1.2, end: 3.3 }],
  }
  const moved = moveClip(censored, 2, 0)!.project
  const quiet = join(dir, 'silence.mp4')
  await render(moved, checkProject(moved), quiet, { width: 160, height: 90 }, {}, () => {}, signal)
  const silence = ff('-i', quiet, '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
  assert.ok(silence.length > 0 && silence.every((v) => v === 0))
})

test('failed or cancelled extraction never leaves a partial output', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-detach-cancel-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const missing = { ...video, path: join(dir, 'missing.mp4') }
  await assert.rejects(extractAudio(missing, dir, AbortSignal.timeout(10_000)), /ffmpeg/)
  const ctrl = new AbortController()
  const task = extractAudio(missing, dir, ctrl.signal)
  ctrl.abort()
  await assert.rejects(task, { name: 'AbortError' })
  assert.deepEqual(await readdir(dir), [])
})
