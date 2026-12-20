import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { parse } from '../src/cli/args'
import { stamp } from '../src/cli/io'
import { jobId } from '../src/core/automation'
import {
  cancelJob,
  createFolder,
  jobStatus,
  jobFolder,
  listJobs,
  persist,
  stateFile,
  type WorkerState,
} from '../src/desktop/automation'
import { manifestHash } from '../src/cli/workflow'
import { validatePipeline, taskSteps, preflight } from '../src/cli/pipeline'

test('manifest order is stable across a worker reload, changes are detected', () => {
  const spec = { base: '/tmp', workflow: false, items: [{ inputs: ['sample.mp4'], project: 'out.cutflow' }] }
  const restored = validatePipeline(spec.items, spec.base, spec.workflow)
  assert.equal(manifestHash(spec), manifestHash(restored))
  assert.notEqual(
    manifestHash({ ...spec, scope: { root: spec.base, version: 'v1' } }),
    manifestHash(restored),
  )
  assert.notEqual(manifestHash({ ...spec, items: [{ project: 'other.cutflow' }] }), manifestHash(restored))
})
test('automation arguments and preflight reject collisions and invalid options before paid work', async () => {
  const job = { inputs: ['example.mp4'], project: 'edit.cutflow' }
  assert.throws(() => validatePipeline([job, { ...job, project: './edit.cutflow' }], tmpdir(), true), /重复/)
  assert.throws(() =>
    validatePipeline([{ ...job, renders: [{ file: 'x.mp4', height: 666 }] }], tmpdir(), true),
  )
  assert.throws(() =>
    validatePipeline([{ ...job, renders: [{ file: 'x.mp4', start: 10, end: 2 }] }], tmpdir(), true),
  )
  assert.throws(() => validatePipeline([{ ...job, outputs: [] }], tmpdir(), true))
  assert.throws(() => taskSteps({ tasks: [{ task: 'tts', text: 'x', file: 'x.mp3' }] }, false))
  assert.throws(() =>
    taskSteps({ tasks: [{ task: 'creative', kind: 'beats', params: { smart: true } }] }, true),
  )
  assert.throws(() => parse(['jobs', 'submit', 'a.json', '--apply']))
  assert.throws(() => parse(['mcp', 'serve', '--root', 'a', '--root', 'b']))
  const example = validatePipeline(
    [{ ...job, project: randomUUID() + '.cutflow', inputs: [randomUUID() + '.mp4'] }],
    tmpdir(),
    true,
  )
  await assert.rejects(
    preflight(example, new Set(), () => 0),
    { code: 'ENOENT' },
  )
})
test('job actions isolate retries, reject unsafe ids and tolerate a corrupt sibling', async (t) => {
  const prior = process.env.CUTFLOW_JOBS_DIR
  const root = await mkdtemp(join(tmpdir(), 'cutflow-state-'))
  process.env.CUTFLOW_JOBS_DIR = root
  t.after(async () => {
    if (prior === undefined) delete process.env.CUTFLOW_JOBS_DIR
    else process.env.CUTFLOW_JOBS_DIR = prior
    await rm(root, { recursive: true, force: true })
  })
  const id = 'job_' + randomUUID().replaceAll('-', '')
  assert(jobId(id))
  assert.throws(() => jobFolder(id + '/..'))
  await createFolder(id)
  const row: WorkerState = {
    id,
    attempt: 1,
    created: Date.now(),
    updated: Date.now(),
    completed: 0,
    total: 1,
    remote: false,
    name: 'test',
    stage: 'check',
    pid: process.pid,
    ticket: 'ticket',
    status: 'running',
  }
  await persist(row, true)
  await assert.rejects(persist(row, true), { code: 'EEXIST' })
  assert.equal((await cancelJob(id)).status, 'cancelling')
  const retry = { ...row, attempt: 2 }
  await persist(retry, true)
  assert.equal((await jobStatus(id)).status, 'running')
  assert(!('ticket' in (await jobStatus(id))))
  assert.equal(JSON.parse(await readFile(stateFile(row), 'utf8')).attempt, 1)
  const damaged = { ...row, id: 'job_' + randomUUID().replaceAll('-', '') }
  await createFolder(damaged.id)
  await writeFile(stateFile(damaged), '{')
  assert.equal((await listJobs()).length, 1)
  await persist({ ...retry, pid: 2147483646 })
  assert.equal((await jobStatus(id)).status, 'interrupted')
})

test('paid voice published just before interruption is reused only when its receipt matches', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cutflow-voice-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'voice.mp3')
  const job = { project: 'out.cutflow', tasks: [{ task: 'tts', file, text: 'hello' }] }
  const p = validatePipeline([job], root, true)
  await writeFile(file, 'published')
  const receipts = new Map([[0, new Map([[file, (await stamp(file))!]])]])
  const check = () => preflight(p, new Set(), () => 0, receipts)
  await assert.rejects(
    preflight(p, new Set(), () => 0),
    { code: 'CONFLICT' },
  )
  assert.deepEqual(await check(), [join(root, 'out.cutflow')])
  await writeFile(file, 'different bytes')
  await assert.rejects(check(), { code: 'CONFLICT' })
  await rm(file)
  await assert.rejects(check(), { code: 'CONFLICT' })
})
