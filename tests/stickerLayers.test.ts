import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { editProject } from '../src/cli/edit'
import { addInputs, describe, load } from '../src/cli/projects'
import { blank, checkProject, editSnapshot, serialize } from '../src/core/document'
import { priorSteps } from '../src/core/history'
import { newLayer, newSticker, layerSpan, placeLayer, splitLayer } from '../src/core/layerEditing'
import { layerValues, setLayerKey } from '../src/core/layers'
import { proofPlan } from '../src/core/proof'
import { insertClip } from '../src/core/rearrange'
import type { Asset, Project } from '../src/core/types'
import { binary } from '../src/desktop/media/runtime'
import { projectText } from '../src/desktop/projectStore'

const main: Asset = {
  id: 'main',
  kind: 'video',
  duration: 25,
  path: 'main.mp4',
  name: 'main.mp4',
  width: 1920,
  height: 1080,
  fps: 30,
  hasAudio: true,
  url: '',
}
const gif: Asset = {
  ...main,
  id: 'gif',
  path: 'heart.gif',
  name: 'heart.gif',
  duration: 0.4,
  hasAudio: false,
  gif: true,
  gifFrameTimes: [0, 0.1, 0.3],
}
const png: Asset = {
  ...main,
  id: 'png',
  path: 'leaf.png',
  name: 'leaf.png',
  duration: 5,
  hasAudio: false,
  still: true,
}
const project: Project = { ...blank(), assets: [main, png, gif], sequence: [main.id] }
const t = checkProject(project)

test('placing stickers centers them and respects the playhead, selection, collisions and locks', () => {
  const first = newSticker(t, gif, 1, undefined, new Set(['layer-1']))
  assert.deepEqual(first.layer, {
    sticker: true,
    track: 2,
    x: 50,
    y: 50,
    scale: 28,
    rotation: 0,
    opacity: 100,
  })
  assert.deepEqual(layerSpan(t, first, gif), { start: 1, end: 4, offset: 0, length: 3 })
  const occupied = checkProject({ ...project, operations: [first] })
  const next = newSticker(occupied, png, 2, 15, new Set(['layer-1', 'layer-3']))
  assert.equal(next.layer.track, 4)
  assert.equal(layerSpan(t, next, png).length, 13)
  assert.equal(newSticker(occupied, png, 24).end, 25)
  assert.throws(() => newSticker(occupied, png, 3, 6, new Set(['layer-1', 'layer-3', 'layer-4'])), /锁定/)
  assert.throws(() => newSticker(t, main, 0), /贴纸/)
  assert.throws(() => newSticker(checkProject(blank()), png, 0), /主轨/)
  assert.throws(() => newSticker(t, png, 25), /一帧/)
})

test('split, retime, insert and segmented preview retain cumulative sticker clock across repeated GIFs', () => {
  const initial = newSticker(t, gif, 0, 20)
  const layer = setLayerKey(setLayerKey(initial.layer, 0, { x: 10 }), 20, { x: 90 })
  const sticker = { ...initial, layer }
  const [left, right] = splitLayer(t, sticker, gif, 7)
  const time = checkProject({ ...project, operations: [left, right] })
  assert.deepEqual(layerSpan(time, right, gif), { start: 7, end: 20, offset: 7, length: 13 })
  assert.equal(layerValues(right.layer, right.mediaOffset!).x, 38)
  const proof = proofPlan(time, [8, 14])
  assert.deepEqual(
    proof.parts.map((s) => s.timeline.overlays![0].mediaOffset),
    [8, 10],
  )
  const inserted = insertClip({ ...project, operations: [sticker] }, png.id, { time: 7 })
  assert.deepEqual(
    checkProject(inserted.project).overlays!.map((o) => [o.start, o.end, o.mediaOffset ?? 0]),
    [
      [0, 7, 0],
      [12, 25, 7],
    ],
  )
  const slower = editProject({ ...project, operations: [sticker] }, [
    { kind: 'speed', start: 0, end: 20, value: 0.5 },
  ])
  assert.equal(checkProject(slower).overlays![0].end, 40)
  const moved = placeLayer(t, right, gif, 1, 20, 5)
  assert.equal(layerSpan(t, moved, gif).length, 20)
})

test('stickers do not change ordinary layers or permit videos, invalid flags or locked tracks', () => {
  const ordinary = newLayer(t, png, 0, 20)
  assert.equal(ordinary.end, 5)
  assert.equal(newLayer(t, gif, 0, 20).end, gif.duration)
  assert.throws(() => placeLayer(t, ordinary, png, 0, 6, 0), /剩余/)
  const layer = { ...ordinary.layer, sticker: true }
  const step = { kind: 'overlay', assetId: '@2', start: 0, end: 20, layer, mediaOffset: 7 }
  const edited = editProject(project, [step])
  assert.equal(checkProject(edited).overlays![0].end, 20)
  assert.throws(() => editProject(project, [{ ...step, assetId: '@1' }]), /贴纸/)
  assert.throws(() => editProject(project, [{ ...step, layer: { ...layer, sticker: 'true' } }]), /标记/)
  assert.throws(() => editProject(project, [{ ...step, layer: { ...layer, sticker: false } }]), /入点/)
  assert.throws(() => editProject({ ...project, trackLocks: ['layer-1'] }, [step]), /锁定/)
})

test('only stickers, GIF assets and retained sticker edits require v6', () => {
  const plain = { ...project, assets: [main, png] }
  const sticker = { ...plain, operations: [newSticker(t, png, 1, 12)] }
  assert.equal(JSON.parse(serialize(plain)).version, 2)
  assert.equal(JSON.parse(serialize({ ...plain, operations: [newLayer(t, png, 1)] })).version, 3)
  assert.equal(JSON.parse(serialize(project)).version, 6)
  assert(!serialize(project).includes('gifFrameTimes'))
  assert.equal(JSON.parse(serialize({ ...sticker, fps: 25 })).version, 6)
  const versions = [{ id: 'one', name: 'sticker', ...editSnapshot(sticker) }]
  assert.equal(JSON.parse(serialize({ ...plain, versions })).version, 6)
  const steps = priorSteps([
    { project: sticker, action: '添加贴纸' },
    { project: plain, action: '移除' },
  ])
  assert.equal(JSON.parse(projectText(plain, steps)).version, 6)
})

test('CLI adds a looping GIF from the media library and reopens the saved project with frame timings', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-sticker-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const signal = AbortSignal.timeout(30000)
  const file = join(dir, 'clip.cutflow')
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=32x32:rate=5:duration=0.4',
    join(dir, 'heart.gif'),
  ])
  const start = await addInputs(
    blank(),
    [resolve('samples/veo_sea.mp4'), { path: 'heart.gif', library: true }],
    dir,
    signal,
  )
  assert.equal(start.sequence.length, 1)
  const result = editProject(start, [
    {
      kind: 'overlay',
      clock: 'output',
      start: 0,
      end: 6,
      mediaOffset: 1,
      assetId: 'heart.gif',
      layer: { sticker: true, track: 1, x: 50, y: 50, scale: 28, rotation: 0, opacity: 100 },
    },
  ])
  await writeFile(file, projectText(result))
  const doc = await load(file, signal)
  const summary = describe(doc.project, true)
  assert.equal(summary.assets[1].gif, true)
  assert.deepEqual(doc.project.assets[1].gifFrameTimes, [0, 0.2])
  assert.deepEqual(summary.timeline!.overlays, checkProject(result).overlays)
})
