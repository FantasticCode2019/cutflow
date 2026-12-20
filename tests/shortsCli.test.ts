import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from '../src/cli/args'
import { execute } from '../src/cli/commands'
import { Outputs } from '../src/cli/io'
import { taskSteps } from '../src/cli/pipeline'
import { addInputs, load } from '../src/cli/projects'
import { blank, checkProject, editSnapshot, serialize } from '../src/core/document'
import type { ShortPick } from '../src/core/shorts'

const signal = new AbortController().signal
async function cli(...argv: string[]) {
  const args = parse(argv)
  if (!args.args) throw Error('missing command')
  const out = new Outputs(signal)
  try {
    const result = await execute(args, {
      signal,
      out,
      remote: args.flag('allow-remote'),
      dry: false,
      progress: () => {},
    })
    await out.commit()
    return result as {
      applied: boolean
      revision: number
      shorts: ShortPick[]
      params: { shorts: unknown[]; source: string }
    }
  } finally {
    await out.clean()
  }
}

test('shorts CLI reviews visible lines once and saves selected variants offline without changing the edit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-shorts-'))
  const saved = { ...process.env }
  t.after(async () => {
    process.env = saved
    await rm(dir, { recursive: true, force: true })
  })
  const file = join(dir, '原片.cutflow')
  const params = join(dir, '已审阅.json')
  const copy = join(dir, '短片.cutflow')
  const p = await addInputs(blank(), ['samples/veo_sea.mp4'], process.cwd(), signal)
  p.revision = 7
  p.transcript = ['导入并整理', '删掉的内容', '添加文字', '剪辑要点'].map((text, i) => ({
    id: 'private-' + i,
    text,
    start: i,
    end: i + 1,
  }))
  p.operations = [{ id: 'private-edit', kind: 'cut', start: 1, end: 2, status: 'applied' }]
  const original = serialize(p)
  await writeFile(file, original)
  process.env.CUTFLOW_LLM_URL = 'https://shorts.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'shorts-test'
  delete process.env.CUTFLOW_LLM_KEY
  const fetch = t.mock.method(globalThis, 'fetch', (_: unknown, init: RequestInit) => {
    const body = String(init.body)
    assert.doesNotMatch(body, /private-|删掉的内容|veo_sea|base64|\.mp4/)
    const { messages, model } = JSON.parse(body)
    assert.equal(model, 'shorts-test')
    const payload = JSON.parse(messages[1].content)
    assert.equal(payload.lines.length, 3)
    assert.equal(payload.lines[1].start, 1)
    assert.equal(payload.prompt, '实操')
    const shorts = ['整理', '文字', '要点'].map((title, i) => ({
      title,
      first: i,
      last: i,
      reason: '展示' + title,
    }))
    return Response.json({ choices: [{ message: { content: JSON.stringify({ shorts }) } }] })
  })
  const command = ['creative', file, 'shorts']
  const draft = [...command, '--params', JSON.stringify({ count: 3, seconds: 5, prompt: '实操' })]
  await assert.rejects(cli(...draft), { code: 'REMOTE_DENIED' })
  await assert.rejects(cli(...draft, '--allow-remote', '--select', '1'), { code: 'USAGE' })
  assert.equal(fetch.mock.callCount(), 0)
  const report = await cli(...draft, '--allow-remote')
  assert.equal(report.applied, false)
  assert.equal(report.revision, 7)
  assert.equal(report.shorts[2].start, 3)
  assert.equal(report.shorts[2].outputStart, 2)
  assert.equal(report.shorts[2].text, '剪辑要点')
  assert.equal(report.params.shorts.length, 3)
  await writeFile(params, JSON.stringify(report.params))
  delete process.env.CUTFLOW_LLM_URL
  const offline = [...command, '--params', '@' + params, '--if-revision', '7']
  await assert.rejects(cli(...offline, '--select', '1,1'), { code: 'USAGE' })
  await assert.rejects(cli(...offline, '--select', '4'), { code: 'USAGE' })
  await assert.rejects(
    cli(...command, '--params', JSON.stringify({ ...report.params, source: 'outdated' }), '--apply'),
    { code: 'CONFLICT' },
  )
  const savedResult = await cli(...offline, '--select', '1,3', '--apply', '-o', copy)
  assert.equal(savedResult.applied, true)
  assert.equal(savedResult.revision, 8)
  assert.equal(await readFile(file, 'utf8'), original)
  const { project } = await load(copy, signal)
  assert.deepEqual(editSnapshot(project), editSnapshot(p))
  assert.deepEqual(
    project.versions?.map((v) => v.name),
    ['整理', '要点'],
  )
  for (const v of project.versions!)
    assert.equal(checkProject({ ...project, ...editSnapshot(v) }).duration, 1)
  await cli('undo', copy)
  assert.equal((await load(copy, signal)).project.versions?.length ?? 0, 0)
  assert.equal(fetch.mock.callCount(), 1)
})

test('shorts workflow accepts reviewed parameters only', () => {
  const task = { task: 'creative', kind: 'shorts' }
  assert.throws(() => taskSteps({ tasks: [{ ...task, params: { count: 2 } }] }, true), /已审阅/)
  assert.throws(() => taskSteps({ tasks: [{ ...task, params: { shorts: [] } }] }, true), /source/)
})
