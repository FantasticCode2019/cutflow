import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank, checkProject, serialize } from '../src/core/document'
import { sceneBoundaries, appendScene, findScenes, sceneSize, type SceneFrame } from '../src/core/scenes'
import { describePoster } from '../src/core/visual'
import { binary, probe } from '../src/desktop/media'
import { analyzeScenes } from '../src/desktop/scenes'

function frame(time: number, r: number, g: number, b: number) {
  const pixels = new Uint8Array(sceneSize.height * sceneSize.width * 4)
  for (let i = 0; i < pixels.length; i += 4) pixels.set([b, g, r, 255], i)
  return { time, pixels, visual: describePoster(pixels, sceneSize)! }
}

test('handling flashes and changes within shots keeps the original matching time', () => {
  const views: SceneFrame[] = [
    frame(0, 70, 70, 70),
    frame(0.25, 255, 255, 255),
    frame(0.5, 70, 70, 70),
    frame(0.75, 90, 90, 90),
    frame(1, 90, 90, 90),
  ]
  const scenes = sceneBoundaries(views, 1.25)
  assert.equal(scenes.length, 1)
  assert.deepEqual(
    scenes[0].frames.map((f) => f.time),
    [0, 0.75],
  )
  assert.equal(scenes[0].end, 1.25)
})

test('an isolated spatial jump separates similarly colored shots but a gradual ramp stays intact', () => {
  const make = (values: number[]) =>
    sceneBoundaries(
      values.map((gray, i) => frame(i / 4, gray, gray, gray)),
      values.length / 4,
    )
  assert.deepEqual(
    make([60, 60, 100, 100]).map((s) => s.start),
    [0, 0.5],
  )
  assert.equal(make([60, 100, 140, 180]).length, 1)
  assert.equal(make([60, 60, 100, 60, 60]).length, 1)
})

test('FFmpeg can index and match individual shots, append a subrange, and preserve unrelated edits', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-scenes-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '场景.mp4')
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:d=1:r=24:s=160x90[a];color=blue:d=1:r=24:s=160x90[b];color=red:d=1:r=24:s=160x90[c];[a][b][c]concat=n=3:v=1:a=0',
    '-c:v',
    'libx264',
    path,
  ])
  const asset = await probe(path)
  const signal = AbortSignal.timeout(30000)
  const result = await analyzeScenes(asset, path, signal)
  assert.deepEqual(
    result.scenes.map((s) => [s.start, s.end]),
    [
      [0, 1],
      [1, 2],
      [2, 3],
    ],
  )
  const query = (q: string, tag = '') => findScenes([asset], [result], q, tag)
  assert.equal(query('场景 blue').length, 1)
  assert.equal(query('暖色', '蓝色').length, 0)
  assert.equal(query('blue red').length, 0)
  assert.equal(query('红色')[0].frame.pixels.length, sceneSize.width * sceneSize.height * 4)
  const matches = findScenes([asset], [result], '', '', query('红色')[0])
  assert.deepEqual(
    matches.map((m) => m.scene.start),
    [2, 1],
  )
  const project = { ...blank(), assets: [asset], sequence: [asset.id] }
  const scene = query('冷色', '蓝色')[0].scene
  const next = { ...project, ...appendScene(project, asset, scene) }
  assert.deepEqual(next.ranges, [
    { in: 0, out: 3 },
    { in: 1, out: 2 },
  ])
  assert.equal(checkProject(next).duration, 4)
  const second = appendScene(next, asset, result.scenes[2])
  assert.deepEqual(second.ranges, [
    { in: 0, out: 3 },
    { in: 1, out: 2 },
    { in: 2, out: 3 },
  ])
  assert.equal(next.ranges.length, 2)
  assert.ok(!serialize(next).includes('pixels'))
  assert.throws(() => appendScene(project, asset, { ...scene, end: 4 }))
  for (const invalid of [-1, 0.2, 1, NaN, Infinity])
    await assert.rejects(analyzeScenes(asset, path, signal, invalid), /范围/)
  await assert.rejects(analyzeScenes({ ...asset, still: true }, path, signal), /视频/)
  await assert.rejects(analyzeScenes(asset, path, AbortSignal.abort()), { name: 'AbortError' })
})

test('explicit long-video range scans preserve absolute media offsets', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-scenes-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'long.mp4')
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:d=300:r=1:s=80x46[a];color=blue:d=2:r=1:s=80x46[b];[a][b]concat=n=2:v=1:a=0',
    '-c:v',
    'libx264',
    path,
  ])
  const a = await probe(path)
  const part = await analyzeScenes(a, path, AbortSignal.timeout(30000), 1)
  assert.equal(part.start, 300)
  assert.equal(part.end, 302)
  assert.equal(part.scenes[0].frames[0].time, 300)
  assert.ok(part.scenes[0].frames[0].visual.tags.includes('蓝色'))
})
