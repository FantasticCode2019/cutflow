import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { checkDetach, detachAudio } from '../src/core/detach'
import { blank, checkProject, serialize } from '../src/core/document'
import { toRecipe } from '../src/core/interchange'
import type { Asset, Project } from '../src/core/types'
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
  const fast = checkProject({
    ...project,
    operations: [{ id: 's', kind: 'speed', value: 2, start: 0, end: 4, status: 'applied' }],
  })
  assert.throws(() => detachAudio(project, fast, fast.clips[0], audio), /倍速/)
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
  for (const shot of mix.clips.slice(0, 2)) assert.throws(() => checkDetach(crossed, mix, shot), /转场/)
  assert.equal(checkDetach(crossed, mix, mix.clips[2]), video)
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
    { id: ops[1].id, assetId: detached.id, start: 1, end: 4, volume: 0.6, mediaOffset: 0.25 },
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
