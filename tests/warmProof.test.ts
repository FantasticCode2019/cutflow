import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { blank } from '../src/core/document'
import { defaultEncoding } from '../src/core/encoding'
import type { QueueItem } from '../src/core/exportQueue'
import type { ProofStats } from '../src/core/proof'
import type { Project } from '../src/core/types'
import { AssetRegistry } from '../src/desktop/assetRegistry'
import { proof } from '../src/desktop/delivery'
import { DesktopJobs } from '../src/desktop/jobs'
import { binary, probe } from '../src/desktop/media'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { deliveryJobs } from '../src/desktop/warmProof'

const noop = () => {}
const segment: [number, number] = [9.5, 10.5]

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'cutflow-warm-'))
  const proofDir = join(root, 'proofs')
  const notifications: string[] = []
  const jobs = new DesktopJobs((name) => notifications.push(name))
  const registry = new AssetRegistry(join(root, 'proxy'), noop)
  t.after(async () => {
    jobs.close()
    await registry.shutdown()
    await rm(root, { recursive: true, force: true })
  })
  const path = join(root, 'video.mp4')
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=96x54:r=30:d=12',
    '-c:v',
    'libx264',
    path,
  ])
  const source = await probe(path)
  source.fingerprint = await mediaFingerprint(path)
  registry.assets.set(source.id, source)
  const project: Project = { ...blank(), assets: [source], sequence: [source.id] }
  const entries: QueueItem[] = []
  const queue = { ready: Promise.resolve(), list: () => entries }
  const scheduler = deliveryJobs({ jobs, queue, registry, proofDir }, () => registry.paths.get('visible'))
  return { ...scheduler, jobs, project, proofDir, registry, notifications, entries }
}

test('preheated parts are a direct current/720 preview hit without changing the visible proof or emitting progress', async (t) => {
  const { job, warmProof, project, proofDir, registry, notifications } = await fixture(t)
  let stats: ProofStats | undefined
  const preview = (range: [number, number]) =>
    job('proof', (signal) =>
      proof(project, proofDir, {}, noop, signal, 'current', 720, range, (value) => {
        stats = value
      }),
    )
  const visible = await preview([0, 1])
  registry.paths.set('visible', visible)
  const warm = await warmProof(project, {}, segment)
  assert.deepEqual(warm, { start: 9.5, end: 10.5, parts: 2, reused: 0, hit: false, continuous: false })
  assert.deepEqual([...registry.paths], [['visible', visible]])
  assert.ok((await stat(visible)).isFile())
  assert.deepEqual(notifications, [])
  assert.notEqual(await preview(segment), visible)
  assert.deepEqual(stats, { ...warm, hit: true, reused: 2 })
})

test('oversized windows, expanded guards and continuous plans stop before cache or source IO', async (t) => {
  const { warmProof, project, proofDir } = await fixture(t)
  project.assets[0].path = join(proofDir, 'absent.mp4')
  await assert.rejects(warmProof(project, {}, [0, 4.1]), /四秒/)
  await assert.rejects(warmProof(project, {}, [-1, 1]), /选区/)
  await assert.rejects(warmProof({ ...project, fps: 29.97 }, {}, segment), /连续合成/)
  project.operations = [{ kind: 'speed', start: 0, end: 12, value: 1.2, status: 'applied', id: 'speed' }]
  await assert.rejects(warmProof(project, {}, [4, 6]), /连续合成/)
  project.operations = [
    {
      kind: 'effect',
      effect: 'denoise',
      params: { strength: 4 },
      start: 0,
      end: 12,
      status: 'applied',
      id: 'denoise',
    },
  ]
  await assert.rejects(warmProof(project, {}, [4, 6]), /连续合成/)
  await assert.rejects(stat(proofDir), { code: 'ENOENT' })
})

test('playback can cancel immediately and foreground requests drain the cancelled writer before starting', async (t) => {
  const { warmProof, job, jobs, project, proofDir, registry } = await fixture(t)
  let calls = 0
  const hydrate = registry.hydrate.bind(registry)
  let preempt: (() => void) | undefined
  registry.hydrate = (...args) => {
    calls++
    const timeline = hydrate(...args)
    if (preempt) queueMicrotask(preempt)
    return timeline
  }
  const early = warmProof(project, {}, segment)
  assert.ok(jobs.has('warmProof'))
  jobs.cancel('warmProof')
  await assert.rejects(early, { name: 'AbortError' })
  assert.equal(calls, 0)
  for (const channel of ['proof', 'export'] as const) {
    let foreground: Promise<void> | undefined
    preempt = () => {
      foreground = job(channel, async () => {
        assert.ok(!jobs.has('warmProof'))
        await assert.rejects(stat(proofDir), { code: 'ENOENT' })
      })
    }
    await assert.rejects(warmProof(project, {}, segment), { name: 'AbortError' })
    assert.ok(foreground)
    await foreground
  }
  assert.equal(calls, 2)
  preempt = undefined
  const old = warmProof(project, {}, segment)
  const latest = warmProof(project, {}, [0, 4])
  await assert.rejects(old, { name: 'AbortError' })
  assert.equal((await latest).end, 4)
  assert.ok((await readdir(proofDir)).every((file) => file.endsWith('.mp4')))
})

test('warm-up yields to a running preview, export, queue resume and queued movies', async (t) => {
  const { warmProof, job, priority, project, entries, proofDir } = await fixture(t)
  const blocked = () => assert.rejects(warmProof(project, {}, segment), /让位/)
  await job('proof', blocked)
  await job('export', blocked)
  await priority(blocked)
  for (const status of ['waiting', 'running'] as const) {
    entries.push({
      id: 'id',
      name: 'queued',
      path: proofDir,
      mode: 'movie',
      platform: 'current',
      quality: 720,
      encoding: defaultEncoding,
      status,
      progress: 0,
    })
    await blocked()
    entries.pop()
  }
  await assert.rejects(stat(proofDir), { code: 'ENOENT' })
})
