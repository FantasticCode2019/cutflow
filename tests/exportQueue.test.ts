import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { copyFile, link, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { blank } from '../src/core/document'
import type { QueueItem, QueueRequest } from '../src/core/exportQueue'
import { ExportQueue } from '../src/desktop/exportQueue'
import { binary, probe } from '../src/desktop/media'
import { mediaFingerprint } from '../src/desktop/projectMedia'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])

async function fixture(t: TestContext, notify?: (items: QueueItem[]) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 队列-'))
  const events: QueueItem[][] = []
  const queue = new ExportQueue((items) => {
    events.push(structuredClone(items))
    notify?.(items)
  })
  t.after(async () => {
    await queue.shutdown()
    await rm(dir, { recursive: true, force: true })
  })
  const file = join(dir, '原片.mp4')
  ff('-f', 'lavfi', '-i', 'color=red:s=160x90:r=30:d=0.6', '-c:v', 'libx264', file)
  const asset = await probe(file)
  asset.fingerprint = await mediaFingerprint(file)
  const request: QueueRequest = {
    project: { ...blank(), assets: [asset], sequence: [asset.id], name: '第一版' },
    mode: 'movie',
    platform: 'current',
    quality: 720,
    frames: {},
  }
  const settle = async () => {
    const limit = Date.now() + 30000
    while (queue.list().some(({ status }) => status === 'waiting' || status === 'running')) {
      assert.ok(Date.now() < limit, JSON.stringify(queue.list()))
      await delay(10)
    }
    return queue.list()
  }
  return { queue, file, request, dir, events, settle }
}

test('FIFO snapshots preserve captions, edits and templates and return actual flat and batch paths', async (t) => {
  const { queue, request, dir, events, settle } = await fixture(t, (items) => {
    if (items.length) items[0].name = 'listener mutation'
  })
  const movie = join(dir, '成片.mp4')
  const flat = join(dir, '合成.mp4')
  const next = structuredClone(request)
  const still = ff(
    '-f',
    'lavfi',
    '-i',
    'color=white:s=1280x720,format=rgba',
    '-frames:v',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2pipe',
    '-',
  )
  request.frames.title = 'data:image/png;base64,' + still.toString('base64')
  request.project.operations.push({
    id: 'title',
    kind: 'caption',
    text: 'title',
    start: 0,
    end: 0.5,
    status: 'applied',
  })
  const first = await queue.enqueue(request, movie)
  next.encoding = { fps: 25, quality: 'compact', codec: 'hevc' }
  const second = await queue.enqueue({ ...next, mode: 'flat', platform: 'shorts' }, flat)
  next.encoding.fps = 29.97
  next.encoding.codec = 'h264'
  next.encoding.bitrate = 2.5
  const third = await queue.enqueue({ ...next, mode: 'batch' }, dir)
  next.encoding.fps = 0
  queue.list()[1].encoding.fps = 0
  await assert.rejects(queue.enqueue(next, join(dir, 'bad.mp4')), /帧率/)
  request.project.assets[0].path = 'missing'
  request.project.operations.length = 0
  request.frames.title = 'invalid'
  next.encoding.fps = 30
  next.project.sequence = []
  next.project.name = '第二版'
  queue.list()[0].progress = 99
  assert.ok(queue.isReserved(flat) && queue.isReserved(movie))
  assert.equal(queue.list()[1].status, 'waiting')
  await assert.rejects(queue.enqueue(next, join(dir, '合成.MP4')), /占用/)
  const result = await settle()
  assert.equal(queue.isReserved(flat), false)
  assert.ok(events.every((items) => items.filter((item) => item.status === 'running').length <= 1))
  const completed = events.flatMap((items) =>
    items.filter((item) => item.status === 'done').map((item) => item.id),
  )
  assert.deepEqual([...new Set(completed)], [first, second, third])
  assert.ok(
    result.every((item) => item.name === '第一版' && item.progress === 1 && item.status === 'done'),
    JSON.stringify(result),
  )
  const progress = events.map((items) => items[0].progress)
  assert.deepEqual(
    progress,
    [...progress].sort((a, b) => a - b),
  )
  assert.ok(progress.some((v) => v > 0 && v < 1))
  const rgb = ff(
    '-i',
    movie,
    '-vf',
    'scale=2:2',
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  )
  assert.ok(rgb.every((n) => n > 220))
  assert.equal(result[0].path, movie)
  assert.match(result[1].path, /\.json$/)
  assert.deepEqual(JSON.parse(await readFile(result[1].path, 'utf8')), {
    clips: [{ src: basename(flat) }],
    output: 'rendered-' + basename(flat),
  })
  const info = await probe(flat)
  assert.deepEqual([info.width, info.height], [720, 1280])
  assert.equal(dirname(result[2].path), dir)
  assert.deepEqual(await readdir(result[2].path), ['001-原片.mp4'])
  assert.deepEqual(
    result.map((item) => item.encoding.fps),
    [30, 25, 29.97],
  )
  const meta = (file: string) =>
    JSON.parse(
      execFileSync(binary('ffprobe'), [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,avg_frame_rate',
        '-of',
        'json',
        file,
      ]).toString(),
    ).streams[0]
  assert.deepEqual(meta(flat), { codec_name: 'hevc', avg_frame_rate: '25/1' })
  assert.deepEqual(meta(join(result[2].path, '001-原片.mp4')), {
    codec_name: 'h264',
    avg_frame_rate: '30000/1001',
  })
  queue.action('clear')
  assert.deepEqual(queue.list(), [])
  assert.ok((await probe(movie)).hasAudio)
})

test('cancel waiting and in-progress renders independently, then retry in submission order', async (t) => {
  let stop = true
  const { queue, request, dir, settle } = await fixture(t, (items) => {
    const current = items.find((i) => i.status === 'running')
    if (stop && current && current.progress > 0) {
      stop = false
      queue.action('cancel', current.id)
    }
  })
  const a = join(dir, 'a.mp4'),
    b = join(dir, 'b.mp4')
  await writeFile(a, 'old')
  const first = await queue.enqueue(request, a)
  const second = await queue.enqueue(request, b)
  queue.action('cancel', second)
  assert.equal(queue.isReserved(b), false)
  assert.throws(() => queue.action('remove', first), /状态/)
  assert.deepEqual(
    (await settle()).map((item) => item.status),
    ['cancelled', 'cancelled'],
  )
  assert.equal(await readFile(a, 'utf8'), 'old')
  assert.deepEqual((await readdir(dir)).sort(), ['a.mp4', '原片.mp4'])
  queue.action('retry', second)
  queue.action('retry', first)
  queue.action('clear')
  assert.deepEqual(
    queue.list().map((i) => i.id),
    [second, first],
  )
  assert.ok((await settle()).every((item) => item.status === 'done'))
  assert.ok((await probe(a)).hasAudio && (await probe(b)).hasAudio)
  queue.action('remove', first)
  assert.deepEqual(
    queue.list().map((item) => item.id),
    [second],
  )
})

test('external edits while waiting or rendering survive retries and leave no stale flat JSON', async (t) => {
  let publish = true
  const { queue, request, dir, settle } = await fixture(t, (items) => {
    if (publish && items[0]?.progress > 0) {
      publish = false
      writeFileSync(items[0].path, 'created during render')
    }
  })
  const owned = join(dir, 'owned.mp4'),
    fresh = join(dir, 'fresh.mp4'),
    existing = join(dir, 'existing.mp4')
  await writeFile(existing, 'old version')
  await queue.enqueue({ ...request, mode: 'flat' }, owned)
  await queue.enqueue(request, fresh)
  await queue.enqueue(request, existing)
  await writeFile(fresh, 'new external file')
  await writeFile(existing, 'edited by another app')
  const jobs = await settle()
  assert.ok(
    jobs.every((item) => item.status === 'failed' && item.error?.includes('目标已变化')),
    JSON.stringify(jobs),
  )
  for (const job of jobs) queue.action('retry', job.id)
  assert.ok((await settle()).every((item) => item.status === 'failed'))
  assert.equal(await readFile(owned, 'utf8'), 'created during render')
  assert.equal(await readFile(fresh, 'utf8'), 'new external file')
  assert.equal(await readFile(existing, 'utf8'), 'edited by another app')
  assert.equal((await readdir(dir)).length, 4)
})

test('retries cannot replace another task and progress events advance by a visible percentage', async (t) => {
  const { queue, request, dir, settle, events } = await fixture(t)
  const output = join(dir, 'same.mp4')
  const queued = queue.enqueue(request, output)
  const first = queue.list()[0].id
  queue.action('cancel', first)
  await queued
  request.project.sequence = Array(8).fill(request.project.assets[0].id)
  const second = await queue.enqueue(request, output)
  assert.throws(() => queue.action('retry', first), /占用/)
  assert.equal((await settle())[1].status, 'done')
  const displayed = events
    .flat()
    .filter((i) => i.id === second && i.status === 'running')
    .map((i) => Math.round(100 * i.progress))
  assert.ok(displayed.length > 1)
  assert.deepEqual(displayed, [...new Set(displayed)])
  const fingerprint = await mediaFingerprint(output)
  queue.action('retry', first)
  assert.match((await settle()).at(-1)!.error!, /目标已变化/)
  assert.equal(await mediaFingerprint(output), fingerprint)
})

test('a replaced source fails its own job, retry after restoration succeeds, and linked originals survive', async (t) => {
  const { queue, request, dir, file, settle } = await fixture(t)
  const changed = join(dir, 'changed.mp4'),
    alias = join(dir, 'alias.mp4')
  await copyFile(file, changed)
  await link(file, alias)
  const other = structuredClone(request)
  other.project.assets[0].path = changed
  await queue.enqueue(request, join(dir, 'first.mp4'))
  const id = await queue.enqueue(other, join(dir, 'next.mp4'))
  await queue.enqueue(request, alias)
  await queue.enqueue(request, join(dir, 'last.mp4'))
  await writeFile(changed, 'replacement')
  const jobs = await settle()
  assert.deepEqual(
    jobs.map((item) => item.status),
    ['done', 'failed', 'failed', 'done'],
  )
  assert.match(jobs[1].error!, /素材/)
  assert.match(jobs[2].error!, /原始素材/)
  assert.equal(await mediaFingerprint(alias), request.project.assets[0].fingerprint)
  await copyFile(file, changed)
  queue.action('retry', id)
  const retried = (await settle()).at(-1)!
  assert.equal(retried.status, 'done')
  assert.equal(retried.error, undefined)
})

test('queue limits and shutdown bound retained tasks, discard pending work and stop a running job', async (t) => {
  const { queue, request, dir } = await fixture(t)
  const out = join(dir, 'out.mp4')
  await assert.rejects(queue.enqueue({ ...request, platform: 'unknown' }, out), /模板/)
  const block = 'x'.repeat(1024 * 1024)
  const frames = Object.fromEntries(Array.from({ length: 129 }, (_, i) => [String(i), block]))
  await assert.rejects(queue.enqueue({ ...request, frames }, out), /128 MB/)
  for (let i = 0; i < 32; i++) await queue.enqueue(request, join(dir, i + '.mp4'))
  await assert.rejects(queue.enqueue(request, out), /32 项/)
  assert.equal(queue.list()[0].status, 'running')
  await queue.shutdown()
  assert.ok(queue.list().every((item) => item.status === 'cancelled'))
  assert.deepEqual(await readdir(dir), ['原片.mp4'])
  await assert.rejects(queue.enqueue(request, out), /关闭/)
})
