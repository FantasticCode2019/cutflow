import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { newWorkflow } from '../src/core/folderWorkflow'
import type { workflowManifest } from '../src/desktop/folderManifest'
import { checkReply, checkRequest, eventChecks, messageChecks } from '../src/desktop/ipc/validation'
import { WorkflowFolders, WorkflowReview } from '../src/desktop/workflowReview'

type Job = ReturnType<typeof workflowManifest>['template']
const id = 'job_' + 'a'.repeat(32)
const yes = async () => true
const unexpected = async () => assert.fail('unexpected confirmation')

async function fixture(t: TestContext, names = ['B 海.MP4', 'A.mov']) {
  const root = await mkdtemp(join(tmpdir(), 'cutflow-预检-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const folders = new WorkflowFolders()
  const draft = newWorkflow()
  for (const role of ['folder', 'destination'] as const) {
    const dir = join(root, role)
    await mkdir(dir)
    draft[role] = await folders.grant(role, dir)
  }
  for (const name of names) await writeFile(join(draft.folder, name), name)

  const checked: Job[][] = []
  const submitted: Job[][] = []
  const progress: number[] = []
  const controller = new AbortController()
  const review = new WorkflowReview(folders, async (args, data, signal, send) => {
    const { jobs } = data as { jobs: Job[] }
    if (args[0] === 'workflow') {
      assert.deepEqual(args, ['workflow', 'run', '-', '--dry-run', '--verify-edits'])
      assert.equal(signal, controller.signal)
      checked.push(structuredClone(jobs))
      send?.(1)
      return {
        checked: jobs.map((job) => ({
          input: job.inputs[0],
          duration: 3,
          files: [...(job.project ? [job.project] : []), ...job.renders.map((r) => r.file)],
        })),
      }
    }
    assert.deepEqual(args, ['jobs', 'submit', '-', '--workflow'])
    submitted.push(structuredClone(jobs))
    return { id }
  })
  const check = () => review.check(draft, controller.signal, (v) => progress.push(v))
  return { root, folders, draft, review, check, checked, submitted, controller, progress }
}

test('folder grants are per window and role, and reject files and the same directory', async (t) => {
  const { folders, draft, review, checked } = await fixture(t)
  const { folder, destination } = draft
  await assert.rejects(new WorkflowFolders().files(folder), /重新选择素材/)
  await assert.rejects(folders.files(destination), /重新选择素材/)
  await assert.rejects(folders.grant('folder', join(folder, 'A.mov')), /请选择文件夹/)
  const check = () => review.check({ ...draft, destination: folder }, new AbortController().signal, () => {})
  await assert.rejects(check(), /重新选择输出/)
  await folders.grant('destination', folder)
  await assert.rejects(check(), /其他文件夹/)
  assert.equal(checked.length, 0)
})

test('empty input, nested videos, links, and misleading source names never launch the CLI', async (t) => {
  const { draft, check, checked } = await fixture(t, ['说明.txt'])
  const sub = join(draft.folder, 'nested')
  await mkdir(sub)
  await writeFile(join(sub, 'clip.mp4'), '')
  if (process.platform !== 'win32') await symlink(join(sub, 'clip.mp4'), join(draft.folder, 'link.mp4'))
  await assert.rejects(check(), /1 至 500/)
  await writeFile(join(draft.folder, 'A\u202Emov.mp4'), '')
  await assert.rejects(check(), /控制字符/)
  assert.equal(checked.length, 0)
})

test('a trial relocates only the selected row, preserving its index and the full reviewed batch', async (t) => {
  const { draft, folders, check, review, checked, submitted, progress } = await fixture(t)
  const { folder, destination } = draft
  draft.steps.push({ kind: 'caption', text: '{index} · {name}', start: 0, end: 1 })
  const plan = await check()
  checkReply('checkWorkflow', plan)
  assert.deepEqual(progress, [1])
  assert.deepEqual(
    plan.items.map((item) => item.input),
    [join(folder, 'A.mov'), join(folder, 'B 海.MP4')],
  )
  const names = ['002-B 海.cutflow', '002-B 海-youtube.mp4', '002-B 海-shorts.mp4']
  assert.deepEqual(
    plan.items[1].files,
    names.map((name) => join(destination, name)),
  )
  assert.deepEqual(await readdir(destination), [])
  for (const index of [-1, 0.5, 2])
    await assert.rejects(review.submit(plan.token, index, unexpected), /试跑素材/)
  const trial = await review.submit(plan.token, 1, unexpected)
  assert.ok(trial)
  checkReply('runWorkflow', trial)
  assert.equal(dirname(trial.directory), destination)
  await folders.verify('destination', trial.directory)
  const selected = checked[0][1]
  assert.equal(selected.steps?.[0].text, '002 · B 海')
  assert.deepEqual(submitted[0], [
    {
      ...selected,
      project: join(trial.directory, names[0]),
      renders: selected.renders.map((r) => ({ ...r, file: join(trial.directory, basename(r.file)) })),
    },
  ])
  const result = await review.submit(plan.token, null, async (...args) => {
    assert.deepEqual(args, [destination, 2, 2])
    return true
  })
  assert.deepEqual(result, { id, directory: destination })
  assert.deepEqual(submitted[1], checked[0])
  await assert.rejects(review.submit(plan.token, null, unexpected), /失效/)
  assert.equal(submitted.length, 2)
})

test('cancelling confirmation preserves the review and each trial has an independent directory', async (t) => {
  const { draft, check, review, submitted } = await fixture(t)
  draft.project = ''
  const { token } = await check()
  assert.equal(await review.submit(token, null, async () => false), null)
  assert.equal(submitted.length, 0)
  const a = await review.submit(token, 0, unexpected)
  const b = await review.submit(token, 0, unexpected)
  assert.ok(a && b)
  assert.notEqual(a.directory, b.directory)
  for (const [i, trial] of [a, b].entries()) {
    assert.equal('project' in submitted[i][0], false)
    assert.equal(dirname(submitted[i][0].renders[0].file), trial.directory)
  }
})

for (const change of ['add', 'remove', 'replace', 'edit'] as const) {
  test('batch rechecks the source snapshot after confirmation · ' + change, async (t) => {
    const { root, draft, check, review, submitted } = await fixture(t)
    const { token } = await check()
    const source = join(draft.folder, 'A.mov')
    await assert.rejects(
      review.submit(token, null, async () => {
        if (change === 'add') await writeFile(join(draft.folder, 'C.mkv'), '')
        if (change === 'remove') await unlink(source)
        if (change === 'replace') {
          await rename(source, join(root, 'old.mov'))
          await writeFile(source, 'A.mov') // same name, contents and byte count, different file
        }
        if (change === 'edit') await writeFile(source, 'new content')
        return true
      }),
      /重新预检/,
    )
    assert.equal(submitted.length, 0)
    assert.deepEqual(await readdir(draft.destination), [])
  })
}

test('a destination replaced at the same path invalidates the grant before trial creation', async (t) => {
  const { root, draft, review, check, submitted } = await fixture(t)
  const { token } = await check()
  await rename(draft.destination, join(root, 'old'))
  await mkdir(draft.destination)
  await assert.rejects(review.submit(token, 0, unexpected), /重新选择输出/)
  assert.deepEqual(await readdir(draft.destination), [])
  assert.equal(submitted.length, 0)
})

test('a stale review, double click, or replacement during confirmation cannot start extra jobs', async (t) => {
  const { review, check, submitted } = await fixture(t)
  const first = await check()
  const second = await check()
  await assert.rejects(review.submit(first.token, null, unexpected), /失效/)
  await assert.rejects(
    review.submit(second.token, null, async () => {
      await assert.rejects(review.submit(second.token, 0, unexpected), /正在提交/)
      await check()
      return true
    }),
    /重新预检/,
  )
  assert.equal(submitted.length, 0)
  const { token } = await check()
  const starting = review.submit(token, null, yes)
  await assert.rejects(review.submit(token, null, unexpected), /正在提交/)
  await starting
  assert.equal(submitted.length, 1)
})

test('cancelled checks discard the previous token and ignore even a late successful reply', async (t) => {
  const { review, check, checked, controller, draft, submitted } = await fixture(t)
  const { token } = await check()
  const { signal } = controller
  await assert.rejects(
    review.check(draft, signal, () => controller.abort()),
    { name: 'AbortError' },
  )
  await assert.rejects(review.submit(token, null, unexpected), /失效/)
  await assert.rejects(check(), { name: 'AbortError' })
  assert.equal(checked.length, 2)
  assert.equal(submitted.length, 0)
})

test('a mismatched CLI review fails closed and a failed trial removes its empty output folder', async (t) => {
  const { folders, draft, check, controller } = await fixture(t)
  const { items } = await check()
  const inspect = (checked: typeof items) => {
    const review = new WorkflowReview(folders, async ([command]) =>
      command === 'workflow' ? { checked } : { id: 'invalid' },
    )
    return { review, check: () => review.check(draft, controller.signal, () => {}) }
  }
  await assert.rejects(inspect(items.slice(1)).check(), /清单与素材不符/)
  await assert.rejects(inspect([...items].reverse()).check(), /清单与素材不符/)
  await assert.rejects(
    inspect(items.map((row) => ({ ...row, files: [...row.files].reverse() }))).check(),
    /清单与素材不符/,
  )
  await assert.rejects(inspect(items.map((row) => ({ ...row, duration: 0 }))).check(), /清单与素材不符/)
  const failed = inspect(items)
  const { token } = await failed.check()
  await assert.rejects(failed.review.submit(token, 1, unexpected), /任务编号/)
  assert.deepEqual(await readdir(draft.destination), [])
})

test('workflow IPC requires a valid draft, explicit trial index or null, and bounded typed replies', () => {
  const draft = { ...newWorkflow(), folder: '/source', destination: '/out' }
  checkRequest('chooseWorkflowFolder', ['folder'])
  checkRequest('chooseWorkflowFolder', ['destination'])
  checkReply('chooseWorkflowFolder', null)
  assert.throws(() => checkRequest('chooseWorkflowFolder', ['file']))
  checkRequest('workflowSources', [draft.folder])
  assert.throws(() => checkRequest('workflowSources', ['']))
  checkReply('workflowSources', Array(500).fill('A.mov'))
  assert.throws(() => checkReply('workflowSources', Array(501).fill('A.mov')))
  checkRequest('openWorkflow', [])
  checkReply('openWorkflow', null)
  checkReply('openWorkflow', { draft, reselect: ['folder', 'destination'] })
  assert.throws(() => checkReply('openWorkflow', { draft, reselect: ['other'] }))
  for (const method of ['saveWorkflow', 'checkWorkflow'] as const) {
    checkRequest(method, [draft])
    assert.throws(() => checkRequest(method, [{ ...draft, project: '../bad.cutflow' }]))
    assert.throws(() => checkRequest(method, [{ ...draft, tasks: [] }]))
  }
  checkReply('saveWorkflow', null)
  const item = { input: 'clip.mp4', duration: 1, files: Array(21).fill('file') }
  checkReply('checkWorkflow', { token: 'ok', items: [item] })
  for (const items of [
    [{ ...item, duration: NaN }],
    [{ ...item, files: Array(22).fill('file') }],
    Array(501).fill(item),
  ])
    assert.throws(() => checkReply('checkWorkflow', { token: 'ok', items }))
  checkRequest('runWorkflow', ['ok', null])
  checkRequest('runWorkflow', ['ok', 0])
  for (const args of [['ok'], ['', null], ['ok', -1], ['ok', 0.5], ['ok', null, draft]])
    assert.throws(() => checkRequest('runWorkflow', args))
  checkReply('runWorkflow', null)
  assert.throws(() => checkReply('runWorkflow', { id: 'invalid', directory: '/out' }))
  assert.throws(() => checkReply('runWorkflow', { id, directory: '' }))
  checkRequest('revealWorkflowFolder', ['/out'])
  assert.throws(() => checkRequest('revealWorkflowFolder', [null]))
  assert.equal(messageChecks.cancel[0]('workflow-check'), true)
  assert.equal(eventChecks['workflow-progress'](0.5), true)
  assert.equal(eventChecks['workflow-progress'](1.01), false)
})
