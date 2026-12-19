import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { blank, checkProject, editSnapshot, editVersion, serialize } from '../src/core/document'
import { appendEdit, openHistory, restoreEdit } from '../src/core/editorHistory'
import { editFps, frameTime, stepFrame } from '../src/core/editClock'
import { defaultEncoding, projectEncoding } from '../src/core/encoding'
import { layerPose, setLayerKey, removeLayerKey } from '../src/core/layers'
import { changeEdge } from '../src/core/extendTrim'
import { edgeTrim } from '../src/core/edgeTrim'
import { selectPackage, variantScope } from '../src/core/packageScope'
import { dropWindow, previewSources } from '../src/core/playbackQuality'
import { proofPlan } from '../src/core/proof'
import type { Project } from '../src/core/types'
import { AssetRegistry } from '../src/desktop/assetRegistry'
import { proof } from '../src/desktop/delivery'
import { checkRequest, checkReply } from '../src/desktop/ipc/validation'
import { binary, probe } from '../src/desktop/media'
import { openProject } from '../src/desktop/openProject'
import { packageProject } from '../src/desktop/portable'
import { projectText, ProjectStore } from '../src/desktop/projectStore'

const path = resolve('samples/veo_sea.mp4')
const signal = () => AbortSignal.timeout(30000)

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-专业剪辑-'))
  const registry = new AssetRegistry(join(dir, 'cache'), () => {})
  t.after(async () => {
    await registry.shutdown()
    await rm(dir, { recursive: true, force: true })
  })
  const a = await probe(path)
  const p: Project = { ...blank(), assets: [a], sequence: [a.id] }
  return { dir, p, registry, a }
}

test('track locks persist across files and backups without becoming undoable edits', async (t) => {
  const { dir, p, registry } = await fixture(t)
  assert.equal(JSON.parse(serialize(p)).version, 1)
  p.trackLocks = ['sound', 'layer-3']
  p.fps = 59.94
  assert.equal(JSON.parse(projectText(p)).version, 5)
  const store = new ProjectStore(dir)
  const key = crypto.randomUUID()
  await store.backup(key, p)
  const { file } = await store.resolve(key)
  const doc = (await openProject(file, registry, async () => null, signal()))!.project
  assert.deepEqual(doc.trackLocks, p.trackLocks)
  assert.equal(doc.fps, p.fps)
  const state = appendEdit(openHistory(doc, '恢复'), { name: 'new' }, '改名')
  assert.equal(restoreEdit(state, 0)!.history[0].project.trackLocks, undefined)
  assert.equal(restoreEdit(state, 0)!.history[0].project.fps, 59.94)
  for (const trackLocks of [['video', 'video'], ['layer-5'], [{}], null]) {
    assert.throws(() => checkProject({ ...p, trackLocks } as Project), /锁定轨道/)
  }
  for (const fps of [0, NaN, 61, 29.98]) assert.throws(() => checkProject({ ...p, fps }), /工程帧率/)
})

test('a v4 layer cannot hide later word edits or be downgraded by a plain layer', () => {
  const p = blank()
  const layer = { track: 1, x: 50, y: 50, rotation: 0, scale: 50, opacity: 100 }
  p.operations.push(
    {
      id: 'anim',
      kind: 'overlay',
      start: 0,
      end: 1,
      status: 'applied',
      layer: { ...layer, keys: [{ time: 0, x: 50, y: 50, scale: 55 }] },
    },
    { id: 'plain', kind: 'overlay', start: 1, end: 2, status: 'applied', layer },
  )
  assert.equal(editVersion(p), 4)
  const words: Project['operations'] = [
    {
      id: 'text',
      kind: 'cut',
      start: 0,
      end: 1,
      status: 'applied',
      wordCut: { text: 'a', from: 0, until: 1 },
    },
  ]
  assert.equal(editVersion({ ...p, operations: [...p.operations, ...words] }), 5)
  p.versions = [{ ...editSnapshot(p), id: 'v', name: '备选', operations: words }]
  assert.equal(editVersion(p), 5)
})

test('NTSC stepping, one-frame trim and the project clock stay aligned to the output grid', async (t) => {
  const { p } = await fixture(t)
  p.fps = 59.94
  p.ranges = [{ in: 1, out: 6 }]
  const rate = 60000 / 1001
  const timeline = checkProject(p)
  assert.equal(editFps(timeline.fps), rate)
  assert.equal(projectEncoding(p).fps, 59.94)
  assert.equal(projectEncoding(p, defaultEncoding).fps, 30)
  assert.throws(() => projectEncoding(p, null as never), /无效的编码设置/)
  let time = 0
  for (let i = 0; i < 200; i++) time = stepFrame(timeline, time, 1)
  assert.equal(time, 200 / rate)
  assert.equal(stepFrame(timeline, time, -1), 199 / rate)
  assert.equal(frameTime(timeline, 35.3 / rate), 35 / rate)
  assert.deepEqual(edgeTrim(timeline, timeline.clips[0], 'start', 1 / rate, 10), [0, 1 / rate])
  const changed = changeEdge(p, { index: 0, edge: 'start', delta: -1 / rate, roll: false })
  assert(Math.abs(checkProject(changed.project).duration - 5 - 1 / rate) < 1e-9)
  const start = setLayerKey({ track: 1, x: 50, y: 50, rotation: 0, scale: 50, opacity: 100 }, 0)
  const next = layerPose(start, 1 / 60, { x: 70 }, 60)
  assert.deepEqual(
    next.keys?.map((k) => k.x),
    [50, 70],
  )
  assert.deepEqual(removeLayerKey(next, 1 / 60, 60), start)
  const plan = proofPlan(timeline, [12 / rate, 87 / rate])
  assert.equal(plan.continuous, true)
  assert.deepEqual(plan.parts[0].window, { fromFrame: 12, toFrame: 87 })
})

test('fractional-rate proof matches the selected frame count, sample clock and cached replay', async (t) => {
  const { p, dir } = await fixture(t)
  for (const fps of [23.976, 29.97, 35, 59.94]) {
    p.fps = fps
    const rate = editFps(fps)
    const selection: [number, number] = [7 / rate, 28 / rate]
    let hit = false
    for (const attempt of [false, true]) {
      const file = await proof(
        p,
        dir,
        {},
        () => {},
        signal(),
        'current',
        720,
        selection,
        (stats) => {
          hit = stats.hit
        },
      )
      assert.equal(hit, attempt)
      const info = JSON.parse(
        execFileSync(binary('ffprobe'), [
          '-v',
          'error',
          '-show_entries',
          'stream=avg_frame_rate,nb_frames,duration_ts',
          '-of',
          'json',
          file,
        ]).toString(),
      )
      assert.equal(Number(info.streams[0].nb_frames), 21)
      assert.equal(
        info.streams[1].duration_ts,
        Math.round((28 * 48000) / rate) - Math.round((7 * 48000) / rate),
      )
    }
  }
})

test('scoped packages preserve referenced media and the selected version without changing the open project', async (t) => {
  const { p, a, dir, registry } = await fixture(t)
  const unused = join(dir, 'unused.mp4')
  await writeFile(unused, 'must not be packaged')
  p.assets.push({ ...a, id: 'unused', path: unused }, { ...a, id: 'other' })
  p.versions = [{ ...editSnapshot(p), sequence: ['other'], name: '早期', id: 'all', fps: 25 }]
  p.trackLocks = ['video']
  const original = structuredClone(p)
  assert.equal(selectPackage(p, 'all'), p)
  assert.deepEqual(
    selectPackage(p, 'current').assets.map((a) => a.id),
    [a.id],
  )
  assert.equal(selectPackage(p, 'referenced').assets.length, 2)
  assert.throws(() => selectPackage(p, 'missing'), /打包范围/)
  const compact = selectPackage(p, variantScope('all'))
  const file = await packageProject(compact, dir, () => {}, signal())
  const data = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(
    data.assets.map((a: { id: string }) => a.id),
    ['other'],
  )
  const loaded = (await openProject(file, registry, async () => null, signal()))!.project
  assert.equal(loaded.fps, 25)
  assert.deepEqual(loaded.trackLocks, p.trackLocks)
  assert.equal(loaded.name, '早期')
  assert.equal(loaded.sequence[0], loaded.assets[0].id)
  assert.deepEqual(p, original)
})

test('playback quality ignores decoder switches and short bursts and prewarms only relevant assets', async (t) => {
  const key = {}
  const sample = (frames: number, dropped: number, source = 'a') =>
    new Map([[key, { source, frames, dropped }]])
  const one = dropWindow(sample(10, 0), sample(40, 2))
  assert.equal(one.streak, 1)
  assert.equal(dropWindow(sample(40, 2), sample(70, 3), one.streak).streak, 2)
  assert.equal(dropWindow(sample(40, 2), sample(70, 4, 'b'), one.streak).streak, 0)
  assert.equal(dropWindow(sample(40, 2), sample(45, 4), one.streak).streak, 0)
  const { p, a } = await fixture(t)
  p.assets.push({ ...a, id: 'b' }, { ...a, id: 'c' }, { ...a, id: 'd' })
  p.sequence.push('b', 'c')
  p.operations.push({ id: 'over', status: 'applied', assetId: 'd', kind: 'overlay', start: 0, end: 1 })
  const timeline = checkProject(p)
  assert.deepEqual([...previewSources(timeline, 0.5)], [a.id, 'd', 'b'])
  assert.deepEqual([...previewSources(timeline, 8)], ['b', 'c'])
})

test('360p proxies stay optional, deduplicate, retain source paths and retire with their assets', async (t) => {
  const { registry } = await fixture(t)
  checkRequest('smoothPreview', ['id', true])
  assert.throws(() => checkRequest('smoothPreview', [{}, true]))
  assert.throws(() => checkReply('smoothPreview', 123))
  await assert.rejects(registry.smoothPreview(path), /已导入/)
  const [a] = await registry.ingest([path], signal())
  const job = registry.smoothPreview(a.id)
  await registry.smoothPreview(a.id, true)
  await assert.rejects(job, { name: 'AbortError' })
  const [one, two] = await Promise.all([registry.smoothPreview(a.id), registry.smoothPreview(a.id)])
  assert.equal(one, two)
  const key = 'smooth-' + a.id
  assert.equal(one, 'cutmedia://local/' + key)
  const lite = await probe(registry.paths.get(key)!)
  assert.deepEqual([lite.width, lite.height, lite.hasAudio], [640, 360, true])
  assert(Math.abs(a.duration - lite.duration) < 0.05)
  assert.equal(registry.assets.get(a.id)?.path, path)
  assert.equal(registry.paths.get(a.id), path)
  registry.retain([])
  assert.equal(registry.paths.has(key), false)
})
