import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtemp, readdir, readFile, writeFile, rm, stat, rename, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { blank } from '../src/core/document'
import type { QueueItem, QueueRequest } from '../src/core/exportQueue'
import { ExportQueue } from '../src/desktop/exportQueue'
import { ExportRecovery } from '../src/desktop/exportRecovery'
import { probe } from '../src/desktop/media/assets'
import { run, input } from '../src/desktop/media/runtime'
import { mediaFingerprint } from '../src/desktop/projectMedia'

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'cutflow-队列恢复 '))
  const state = join(root, 'export-queue-v1')
  const file = join(root, '原片.mp4')
  const output = join(root, '导出.mp4')
  const queues: ExportQueue[] = []
  t.after(async () => {
    for (const queue of queues) await queue.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  await run('ffmpeg', ['-f', 'lavfi', '-i', 'color=red:s=160x90:r=30:d=1', '-c:v', 'libx264', file])
  const a = await probe(file)
  a.fingerprint = await mediaFingerprint(file)
  const req: QueueRequest = {
    project: { ...blank(), assets: [a], sequence: [a.id], name: '队列快照' },
    mode: 'movie',
    quality: 720,
    platform: 'current',
    frames: {},
    encoding: { fps: 29.97, codec: 'h264', quality: 'compact', bitrate: 2 },
  }
  const launch = async (
    confirm?: (path: string) => Promise<boolean>,
    listener: (items: QueueItem[]) => void = () => {},
    inspect?: (path: string) => void,
  ) => {
    const q = new ExportQueue(listener, state, confirm, inspect)
    queues.push(q)
    await q.ready
    return q
  }
  const interrupt = async () => {
    const q = await launch()
    const id = await q.enqueue(req, output)
    await q.shutdown()
    assert.equal(q.list()[0].status, 'paused')
    return id
  }
  return { root, state, file, output, req, launch, interrupt }
}
async function settle(q: ExportQueue) {
  const limit = Date.now() + 30000
  while (q.list().some((j) => ['running', 'waiting'].includes(j.status))) {
    assert(Date.now() < limit, JSON.stringify(q.list()))
    await delay(10)
  }
  return q.list()[0]
}

test('a saved queue restores a fixed selection, rendered text and settings only after confirmation', async (t) => {
  const { req, output, interrupt, launch, state, file } = await setup(t)
  const png = await run('ffmpeg', [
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
  ])
  req.selection = [0.2, 0.7]
  req.mode = 'flat'
  req.inspect = true
  req.project.transcript = [{ id: 'line', start: 0, end: 0.9, text: '未使用的私人逐字稿' }]
  req.project.operations.push({
    id: 'title',
    kind: 'caption',
    text: '白色字幕',
    prompt: '私人提示',
    start: 0,
    end: 1,
    status: 'applied',
  })
  req.frames.title = 'data:image/png;base64,' + png.toString('base64')
  const id = await interrupt()
  assert.equal((await new ExportRecovery(state).read(id)).request.inspect, true)
  const snapshot = await readFile(join(state, id + '.job'), 'utf8')
  assert.doesNotMatch(snapshot, /私人/)
  assert.match(snapshot, /白色字幕/)
  req.selection[1] = 0.3
  req.project.name = '后续修改'
  req.frames.title = 'bad'
  req.inspect = false
  const reviews: string[] = []
  const reopened = await launch(undefined, undefined, (path) => reviews.push(path))
  await reopened.action('clear')
  const [saved] = reopened.list()
  assert.equal(saved.name, '队列快照')
  assert.equal(saved.status, 'paused')
  assert.equal(saved.inspect, true)
  saved.inspect = false
  assert.deepEqual(reviews, [])
  assert.deepEqual(saved.selection, [0.2, 0.7])
  assert.deepEqual(saved.encoding, req.encoding)
  saved.selection![1] = 0.8
  assert(reopened.protectedMedia().includes(file))
  assert(reopened.protectedMedia().includes(output))
  await assert.rejects(stat(output), { code: 'ENOENT' })
  await reopened.action('resume', id)
  const item = await settle(reopened)
  assert.equal(item.status, 'done', item.error)
  assert.match(item.path, /\.json$/)
  assert.deepEqual(reviews, [output])
  assert.equal(JSON.parse(await readFile(item.path, 'utf8')).clips[0].src, '导出.mp4')
  const result = await probe(output)
  assert(Math.abs(result.fps - 29.97) < 0.001)
  assert(Math.abs(result.duration - 0.5) < 0.01)
  const rgb = await run('ffmpeg', [
    ...input(output),
    '-vf',
    'scale=2:2',
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  ])
  assert(rgb.every((v) => v > 220))
  await reopened.shutdown()
  assert.deepEqual(await readdir(state), [])
  assert.deepEqual((await launch()).list(), [])
})

test('restore refuses changed destinations, changed media and unverified overwrite approvals', async (t) => {
  const { file, output, interrupt, launch } = await setup(t)
  const original = await readFile(file)
  await writeFile(output, '以前的导出')
  const id = await interrupt()
  let approved = false
  const q = await launch(async (path) => {
    assert.equal(path, output)
    return approved
  })
  await q.action('resume', id)
  assert.equal(q.list()[0].status, 'paused')
  approved = true
  await writeFile(file, '更换的原片')
  await q.action('resume', id)
  assert.match((await settle(q)).error!, /素材/)
  assert.equal(await readFile(output, 'utf8'), '以前的导出')
  await writeFile(file, original)
  await writeFile(output, '其他程序写入的新文件')
  await assert.rejects(q.action('retry', id)!, /目标已变化/)
  assert.equal(await readFile(output, 'utf8'), '其他程序写入的新文件')
  await q.action('remove', id)
  assert.deepEqual((await launch()).list(), [])
})

test('cancelled and completed jobs disappear while paused jobs survive clearing or a damaged sibling', async (t) => {
  const { root, state, launch, req, output } = await setup(t)
  const q = await launch()
  req.project.sequence = Array(20).fill(req.project.assets[0].id)
  const first = await q.enqueue(req, output)
  const second = await q.enqueue(req, join(root, '2.mp4'))
  const third = await q.enqueue(req, join(root, '3.mp4'))
  await q.action('cancel', second)
  await q.shutdown()
  assert.equal((await readdir(state)).length, 2)
  await writeFile(join(state, first + '.job'), '{"malformed":')
  const next = await launch()
  const list = next.list()
  assert.equal(list.length, 2)
  assert.equal(list.find((i) => i.id === first)?.unreadable, true)
  await assert.rejects(next.action('retry', first)!, /状态/)
  await next.action('clear')
  assert.deepEqual(
    next.list().map((i) => i.id),
    [third],
  )
  await next.action('remove', third)
  assert.deepEqual(await readdir(state), [])
})

async function interruptedBatch(t: TestContext) {
  const setupBatch = await setup(t)
  const { req, launch, root } = setupBatch
  const a = req.project.assets[0]
  req.project.assets.push({ ...a, id: 'duplicate', name: '第二个.mp4' })
  req.mode = 'batch'
  req.inspect = true
  await assert.rejects((await launch()).enqueue({ ...req, selection: [0, 0.5] }, root), /选区/)
  let stopped: Promise<void> | undefined
  const q = await launch(undefined, (items) => {
    if (!stopped && items[0]?.completed === 1) stopped = q.shutdown()
  })
  const id = await q.enqueue(req, root)
  const paused = await settle(q)
  assert.equal(paused.status, 'paused', paused.error)
  assert(stopped)
  await stopped
  const dir = paused.directory!
  const first = join(dir, '001-原片.mp4')
  const second = join(dir, '002-第二个.mp4')
  assert.deepEqual(await readdir(dir), ['001-原片.mp4'])
  return { ...setupBatch, id, first, second, dir }
}

test('resumed batch verifies completed files, skips only matching outputs, and protects later collisions', async (t) => {
  const { state, launch, id, dir, first, second } = await interruptedBatch(t)
  const reviews: string[] = []
  const q = await launch(undefined, undefined, (path) => reviews.push(path))
  const item = q.list()[0]
  assert.equal(item.inspect, true)
  assert.deepEqual(reviews, [])
  assert.equal(item.completed, 1)
  assert.equal(item.total, 2)
  assert.equal(item.directory, dir)
  assert.equal(item.progress, 0.5)
  assert(q.protectedMedia().includes(first))
  const bytes = await readFile(first)
  await writeFile(first, 'different')
  await q.action('resume', id)
  assert.match((await settle(q)).error!, /已完成文件/)
  assert.deepEqual(reviews, [])
  await writeFile(first, bytes)
  const saved = await stat(first, { bigint: true })
  await writeFile(second, 'new file')
  await q.action('retry', id)
  assert.match((await settle(q)).error!, /占用/)
  assert.deepEqual(reviews, [first])
  assert.equal(await readFile(second, 'utf8'), 'new file')
  await rename(second, second + '.bak')
  await q.action('retry', id)
  const finished = await settle(q)
  assert.equal(finished.status, 'done', finished.error)
  assert.equal(finished.completed, 2)
  assert.equal(finished.path, dir)
  assert.deepEqual(reviews, [first, second])
  const now = await stat(first, { bigint: true })
  assert.equal(saved.ino, now.ino)
  assert.equal(saved.mtimeNs, now.mtimeNs)
  assert((await probe(second)).duration > 0.9)
  await q.shutdown()
  assert.deepEqual(await readdir(state), [])
})

test('batch reconciles an interruption between exclusive publication and its progress update', async (t) => {
  const { state, launch, id, first, second } = await interruptedBatch(t)
  const store = new ExportRecovery(state)
  const record = (await store.progress(id, 2))!
  await store.checkpoint(id, { ...record, files: [], pending: record.files[0] })
  const saved = await stat(first, { bigint: true })
  const reviews: string[] = []
  const q = await launch(undefined, undefined, (path) => reviews.push(path))
  await q.action('resume', id)
  const finished = await settle(q)
  assert.equal(finished.status, 'done', finished.error)
  assert.equal((await stat(first, { bigint: true })).mtimeNs, saved.mtimeNs)
  assert((await probe(second)).hasAudio)
  assert.deepEqual(reviews, [first, second])
})

test('queue refuses a substituted batch folder and declines unrecorded export on a failed snapshot write', async (t) => {
  const { dir, launch, id, state, req, root } = await interruptedBatch(t)
  await rename(dir, dir + '-saved')
  await mkdir(dir)
  const q = await launch()
  await q.action('resume', id)
  assert.match((await settle(q)).error!, /目录已变化/)
  assert.deepEqual(await readdir(dir), [])
  await q.shutdown()
  await rename(state, state + '-saved')
  await writeFile(state, 'ordinary file')
  const invalid = new ExportQueue(() => {}, state)
  await assert.rejects(invalid.enqueue(req, root))
  assert.deepEqual(invalid.list(), [])
  await invalid.shutdown()
})

test('enqueue acknowledgement survives abrupt process termination without graceful shutdown', async (t) => {
  const { req, launch, state, output } = await setup(t)
  const script = `
    import { ExportQueue } from './src/desktop/exportQueue.ts'
    const [,state,output,request]=process.argv
    const queue=new ExportQueue(()=>{},state)
    await queue.enqueue(JSON.parse(request),output)
    // Windows reports process termination as an exit code, not a POSIX signal.
    if (process.platform==='win32') process.exit(99)
    process.kill(process.pid,'SIGKILL')
  `
  const child = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script, state, output, JSON.stringify(req)],
    { encoding: 'utf8', timeout: 20000 },
  )
  assert.ifError(child.error)
  if (process.platform === 'win32') assert.equal(child.status, 99, child.stderr)
  else assert.equal(child.signal, 'SIGKILL', child.stderr)
  const reviews: string[] = []
  const restored = await launch(undefined, undefined, (path) => reviews.push(path))
  const [item] = restored.list()
  assert.equal(item.inspect, undefined)
  assert.equal(item.status, 'paused')
  assert.equal(item.path, output)
  await assert.rejects(stat(output), { code: 'ENOENT' })
  await restored.action('resume', item.id)
  assert.equal((await settle(restored)).status, 'done')
  assert.deepEqual(reviews, [])
  assert((await probe(output)).hasAudio)
})

test('an unchanged old file is replaced only after fresh, explicit approval', async (t) => {
  const { launch, interrupt, output } = await setup(t)
  await writeFile(output, 'prior')
  const id = await interrupt()
  const unconfirmed = await launch()
  await assert.rejects(unconfirmed.action('resume', id)!, /再次确认/)
  assert.equal(await readFile(output, 'utf8'), 'prior')
  await unconfirmed.shutdown()
  let asked = 0
  const approved = await launch(async (path) => {
    assert.equal(path, output)
    asked++
    return true
  })
  await approved.action('resume', id)
  assert.equal((await settle(approved)).status, 'done')
  assert.equal(asked, 1)
  assert((await probe(output)).duration > 0.9)
})

test('selected batch sources keep exact IDs and numbering through restart', async (t) => {
  const { req, root, launch } = await setup(t)
  const first = req.project.assets[0]
  const other = { ...first, id: 'second', name: '选中.mp4' }
  req.project.assets.push(other)
  req.batchInputs = [other.id]
  req.mode = 'batch'
  const q = await launch()
  const id = await q.enqueue(req, root)
  await q.shutdown()
  const restarted = await launch()
  assert.equal(restarted.list()[0].total, 1)
  await restarted.action('resume', id)
  const job = await settle(restarted)
  assert.equal(job.status, 'done', job.error)
  assert.deepEqual(await readdir(job.directory!), ['001-选中.mp4'])
})

test('a replaced batch member with matching media is inspected again on retry', async (t) => {
  const { launch, id, first, second } = await interruptedBatch(t)
  const reviews: string[] = []
  const q = await launch(undefined, undefined, (path) => reviews.push(path))
  await writeFile(second, 'taken')
  await q.action('resume', id)
  assert.match((await settle(q)).error!, /占用/)
  assert.deepEqual(reviews, [first])
  await rename(first, first + '.previous')
  await writeFile(first, await readFile(first + '.previous'))
  await rename(second, second + '.previous')
  await q.action('retry', id)
  const finished = await settle(q)
  assert.equal(finished.status, 'done', finished.error)
  assert.deepEqual(reviews, [first, first, second])
})

test('inspection scheduling errors leave published movies, recipes and batch checkpoints intact', async (t) => {
  const { req, launch, root, output } = await setup(t)
  const reviews: string[] = []
  const q = await launch(undefined, undefined, (path) => {
    reviews.push(path)
    throw Error('cannot start inspection')
  })
  await q.enqueue({ ...req, mode: 'flat', inspect: true }, output)
  const flat = await settle(q)
  assert.equal(flat.status, 'done', flat.error)
  assert.match(flat.error!, /质检/)
  assert.equal(JSON.parse(await readFile(flat.path, 'utf8')).clips[0].src, '导出.mp4')
  assert((await probe(output)).hasAudio)
  await q.action('clear')
  await q.enqueue({ ...req, mode: 'batch', inspect: true }, root)
  const batch = await settle(q)
  assert.equal(batch.status, 'done', batch.error)
  assert.match(batch.error!, /质检/)
  assert.equal(batch.completed, 1)
  assert.deepEqual(reviews, [output, join(batch.path, '001-原片.mp4')])
})

test('invalid inspection flags are rejected on enqueue and isolated on restore', async (t) => {
  const { req, launch, output, interrupt, state } = await setup(t)
  const invalid = { ...req, inspect: 'true' as unknown as boolean }
  const q = await launch()
  await assert.rejects(q.enqueue(invalid, output), /质检/)
  await q.shutdown()
  const id = await interrupt()
  const store = new ExportRecovery(state)
  const record = await store.read(id)
  assert.equal(record.request.inspect, undefined)
  record.request.inspect = invalid.inspect
  await store.save(id, record)
  const restored = await launch()
  assert.equal(restored.list()[0].unreadable, true)
  await assert.rejects(async () => restored.action('resume', id))
  await assert.rejects(stat(output), { code: 'ENOENT' })
})
