import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { blank } from '../src/core/document'
import type { QueueItem, QueueRequest } from '../src/core/exportQueue'
import { ExportQueue } from '../src/desktop/exportQueue'
import { ExportRecovery } from '../src/desktop/exportRecovery'
import { probe } from '../src/desktop/media/assets'
import { input, run } from '../src/desktop/media/runtime'
import { mediaFingerprint } from '../src/desktop/projectMedia'

async function settle(q: ExportQueue) {
  const limit = Date.now() + 60_000
  while (q.list().some((job) => ['running', 'waiting'].includes(job.status))) {
    assert(Date.now() < limit, JSON.stringify(q.list()))
    await delay(10)
  }
  return q.list().at(-1)!
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'Cutflow 续算-'))
  const state = join(dir, 'queue')
  const store = new ExportRecovery(state)
  const file = join(dir, '原片.mp4')
  const output = join(dir, '成片.mp4')
  const queues: ExportQueue[] = []
  const inspected: string[] = []
  t.after(async () => {
    for (const queue of queues) await queue.shutdown()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  // Keep the real queue's 720p option but use a panoramic source to minimize
  // encoding work. Distinct colors straddle both cuts of a three-part movie.
  await run('ffmpeg', [
    '-f',
    'lavfi',
    '-i',
    "color=red:s=320x32:r=24:d=20.75,drawbox=c=blue:t=fill:enable='gte(t,10)',drawbox=c=lime:t=fill:enable='gte(t,20)'",
    '-f',
    'lavfi',
    '-i',
    'sine=f=712:r=48000:d=20.75',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    file,
  ])
  const a = await probe(file)
  a.fingerprint = await mediaFingerprint(file)
  const req: QueueRequest = {
    project: { ...blank(), assets: [a], sequence: [a.id], ratio: 'original', name: '续算快照' },
    mode: 'movie',
    quality: 720,
    platform: 'current',
    frames: {},
    inspect: true,
    segmentSeconds: 10,
    encoding: { fps: 24, codec: 'h264', quality: 'compact' },
  }
  async function launch(changed: (items: QueueItem[]) => void = () => {}) {
    const q = new ExportQueue(
      changed,
      state,
      async () => true,
      (path) => inspected.push(path),
    )
    queues.push(q)
    await q.ready
    return q
  }
  async function interrupt(point: number | 'join') {
    let stopped: Promise<void> | undefined
    const q = await launch(([item]) => {
      const s = item?.segments
      if (
        !stopped &&
        item?.status === 'running' &&
        s &&
        (point === 'join' ? s.stage === 'join' : s.stage === 'video' && s.completed === point)
      )
        stopped = q.shutdown()
    })
    const id = await q.enqueue(req, output)
    const paused = await settle(q)
    assert.equal(paused.status, 'paused', paused.error)
    assert(stopped)
    await stopped
    assert.deepEqual(inspected, [])
    const parts = (await readdir(q.segmentDirectory))
      .filter((f) => f.endsWith('.mp4'))
      .map((f) => join(q.segmentDirectory, f))
    assert.equal(parts.length, point === 'join' ? 3 : point)
    return { id, parts }
  }
  return { dir, state, store, file, output, req, inspected, launch, interrupt }
}

test('queue restart retains the original snapshot and resumes from a verified video checkpoint', async (t) => {
  const { store, output, req, inspected, interrupt, launch } = await fixture(t)
  const {
    id,
    parts: [first],
  } = await interrupt(1)
  const before = await stat(first, { bigint: true })
  await assert.rejects(stat(output), { code: 'ENOENT' })
  assert.equal((await store.read(id)).request.segmentSeconds, 10)
  assert.equal((await store.segments(id))?.completed, 1)
  req.segmentSeconds = 30
  req.project.name = '后续编辑'
  const q = await launch()
  const [paused] = q.list()
  assert.equal(paused.status, 'paused')
  assert.equal(paused.segmentSeconds, 10)
  assert.equal(paused.name, '续算快照')
  assert.equal(paused.segments?.completed, 1)
  assert(paused.progress > 0 && paused.progress < 1)
  paused.segments!.completed = 3
  assert.equal(q.list()[0].segments?.completed, 1)
  await q.action('resume', id)
  const done = await settle(q)
  assert.equal(done.status, 'done', done.error)
  assert.deepEqual(done.segments, {
    stage: 'complete',
    total: 3,
    completed: 3,
    reused: 1,
    audioReused: false,
  })
  const after = await stat(first, { bigint: true })
  assert.equal(after.ino, before.ino)
  assert.equal(after.mtimeNs, before.mtimeNs)
  assert.deepEqual(inspected, [output])
  assert.deepEqual(await store.ids(), [])
  assert.equal(await store.segments(id), undefined)
  const result = await probe(output)
  assert.equal(result.duration, 20.75)
  assert.equal(result.hasAudio, true)
  const pixels = await run('ffmpeg', [
    ...input(output),
    '-vf',
    "select='eq(n,239)+eq(n,240)+eq(n,479)+eq(n,480)',scale=1:1",
    '-fps_mode',
    'passthrough',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  ])
  assert.equal(pixels.length, 12)
  assert.deepEqual(
    Array.from(pixels, (v) => (v > 180 ? 1 : 0)),
    [1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0],
  )
})

test('a damaged progress hint does not discard the snapshot, and a modified part is rebuilt before joining', async (t) => {
  const { state, output, interrupt, launch } = await fixture(t)
  const {
    id,
    parts: [bad],
  } = await interrupt('join')
  await writeFile(join(state, id + '.segments'), 'interrupted checkpoint')
  const original = await readFile(bad)
  const edited = Buffer.from(original)
  edited[edited.length - 1] ^= 1
  await writeFile(bad, edited)
  const q = await launch()
  assert.equal(q.list()[0].status, 'paused')
  assert.equal(q.list()[0].segments, undefined)
  await q.action('resume', id)
  const done = await settle(q)
  assert.equal(done.status, 'done', done.error)
  assert.deepEqual(done.segments, { stage: 'complete', total: 3, completed: 3, reused: 2, audioReused: true })
  assert(!(await readFile(bad)).equals(edited))
  assert.equal((await probe(output)).duration, 20.75)
})

test('resuming a segmented job after source replacement protects a prior movie and never queues inspection', async (t) => {
  const { file, output, inspected, interrupt, launch } = await fixture(t)
  await writeFile(output, '上次成片')
  const { id } = await interrupt(1)
  await writeFile(file, '素材被替换')
  const q = await launch()
  await q.action('resume', id)
  const failed = await settle(q)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error!, /素材/)
  assert.deepEqual(inspected, [])
  assert.equal(await readFile(output, 'utf8'), '上次成片')
})

test('older queue snapshots stay continuous, invalid segment settings cannot run, and progress hints are discarded with a job', async (t) => {
  const { store, req, output, launch, dir } = await fixture(t)
  const q = await launch()
  await assert.rejects(new ExportQueue(() => {}).enqueue(req, output), /持久化/)
  for (const segmentSeconds of [9, 10.25, 601, NaN])
    await assert.rejects(q.enqueue({ ...req, segmentSeconds }, output), /分段/)
  await assert.rejects(q.enqueue({ ...req, mode: 'batch' }, dir), /分段/)
  const id = await q.enqueue(req, output)
  await q.shutdown()
  const saved = await store.read(id)
  delete saved.request.segmentSeconds
  await store.save(id, saved)
  await store.saveSegments(id, { stage: 'video', completed: 1, total: 2, reused: 1, audioReused: false })
  const old = await launch()
  const [item] = old.list()
  assert.equal(item.status, 'paused')
  assert.equal(item.segmentSeconds, undefined)
  assert.equal(item.segments, undefined)
  assert.equal(item.progress, 0)
  await old.shutdown()
  saved.request.segmentSeconds = -1
  await store.save(id, saved)
  const invalid = await launch()
  assert.equal(invalid.list()[0].unreadable, true)
  await assert.rejects(invalid.action('retry', id)!, /状态/)
  await invalid.action('remove', id)
  assert.deepEqual(await store.ids(), [])
  assert.equal(await store.segments(id), undefined)
})
