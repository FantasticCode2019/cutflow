import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from '../src/cli/args'
import { execute } from '../src/cli/commands'
import { Outputs } from '../src/cli/io'
import { jobsCommand } from '../src/cli/jobs'
import { load } from '../src/cli/projects'
import { checkProject } from '../src/core/document'
import type { Reframe } from '../src/core/reframe'

const signal = new AbortController().signal
async function cli(...argv: string[]) {
  const args = parse(argv)
  if (!args.args) throw Error('missing command')
  const out = new Outputs(signal)
  try {
    const run = args.command === 'workflow' ? jobsCommand : execute
    const result = await run(args, {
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
      params: { clip: number; portrait: boolean; frame: Reframe; source: string }
    }
  } finally {
    await out.clean()
  }
}

test('CLI reviews only numbered JPEGs, protects manual keys and reuses the approved crop offline', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-reframe-'))
  const env = { ...process.env }
  t.after(async () => {
    process.env = env
    await rm(dir, { recursive: true, force: true })
  })
  process.env.CUTFLOW_LLM_URL = 'https://reframe.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'reframe-test'
  delete process.env.CUTFLOW_LLM_KEY
  const frames = Array.from({ length: 8 }, (_, i) => ({ id: i + 1 }))
  const fetch = t.mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
    assert.equal(String(url), 'https://reframe.invalid/v1/chat/completions')
    const body = String(init.body)
    assert.doesNotMatch(body, /private-|veo_sea|\.mp4|\.cutflow/)
    const { messages, model } = JSON.parse(body)
    assert.equal(model, 'reframe-test')
    const [prompt, ...images] = messages[1].content
    assert.deepEqual(JSON.parse(prompt.text), { subject: '海浪', frames })
    assert.equal(images.length, frames.length)
    for (const image of images) {
      const url = image.image_url.url
      assert.deepEqual(image, { type: 'image_url', image_url: { url } })
      assert.match(url, /^data:image\/jpeg;base64,\/9j\//)
    }
    const centers = frames.map(({ id }) => ({ id, x: 30 + id * 5, y: 50 }))
    return Response.json({ choices: [{ message: { content: JSON.stringify({ centers }) } }] })
  })

  const file = join(dir, 'private-original.cutflow')
  const copy = join(dir, '竖版.cutflow')
  const plan = join(dir, '已审阅.json')
  const manual = { time: 2, x: 19, y: 50 }
  const step = { kind: 'reframe', clip: 2, frame: { x: 19, y: 50, keys: [manual] } }
  await cli('create', file, 'samples/veo_sea.mp4', '--ratio', '16:9')
  const { revision } = await cli('edit', file, '--steps', JSON.stringify([{ kind: 'split', start: 2 }, step]))
  const original = await readFile(file, 'utf8')
  const command = ['creative', file, 'reframe', '--params']
  const input = { clip: 2, subject: '海浪', portrait: true }
  await assert.rejects(cli(...command, JSON.stringify(input)), { code: 'REMOTE_DENIED' })
  await assert.rejects(cli(...command, '{"clip":3}', '--allow-remote'), { code: 'USAGE' })
  assert.equal(fetch.mock.callCount(), 0)
  const report = await cli(...command, JSON.stringify(input), '--allow-remote')
  assert.equal(report.applied, false)
  assert.equal(report.revision, revision)
  const { params } = report
  assert.equal(params.clip, 2)
  assert.equal(params.portrait, true)
  assert.match(params.source, /^[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(params), /private-|veo_sea|base64|海浪/)
  const keys = params.frame.keys!
  assert.equal(keys.length, 8)
  assert.deepEqual(keys[0], manual)
  assert(keys.slice(1).every((k) => k.auto && k.time > 2 && k.time < 7.5))
  assert.equal(keys.at(-1)!.x, 70)

  delete process.env.CUTFLOW_LLM_URL
  await writeFile(plan, JSON.stringify(params))
  await assert.rejects(cli(...command, JSON.stringify({ ...params, clip: 1 }), '--apply'), {
    code: 'CONFLICT',
  })
  const saved = await cli(...command, '@' + plan, '--if-revision', String(revision), '--apply', '-o', copy)
  assert.equal(saved.applied, true)
  assert.equal(saved.revision, revision + 1)
  const { project } = await load(copy, signal)
  assert.equal(project.ratio, '9:16')
  assert.deepEqual(
    checkProject(project).clips.map((c) => c.reframe),
    [undefined, params.frame],
  )
  await cli('undo', copy)
  const previous = (await load(copy, signal)).project
  assert.equal(previous.ratio, '16:9')
  assert.deepEqual(checkProject(previous).clips[1].reframe, step.frame)
  // Undo restores the exact shot but the revision must still expire the proposal.
  await assert.rejects(cli('creative', copy, 'reframe', '--params', '@' + plan, '--apply'), {
    code: 'CONFLICT',
  })
  await cli('edit', copy, '--steps', JSON.stringify([{ ...step, frame: null }]))
  assert.equal(checkProject((await load(copy, signal)).project).clips[1].reframe, undefined)
  await cli('settings', copy, '--locks', 'video')
  await assert.rejects(
    cli('creative', copy, 'reframe', '--params', JSON.stringify(input), '--allow-remote'),
    /视频轨已锁定/,
  )

  const workflow = join(dir, '批量.json')
  const batch = join(dir, '批量.cutflow')
  async function run(reviewed: unknown) {
    const tasks = [{ task: 'creative', kind: 'reframe', params: reviewed }]
    await writeFile(workflow, JSON.stringify({ jobs: [{ source: file, project: batch, tasks }] }))
    return cli('workflow', 'run', workflow)
  }
  await assert.rejects(run(input), /已审阅/)
  await assert.rejects(run({ ...params, source: undefined }), /已审阅/)
  await run(params)
  assert.deepEqual(checkProject((await load(batch, signal)).project).clips[1].reframe, params.frame)
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal(fetch.mock.callCount(), 1)
})
