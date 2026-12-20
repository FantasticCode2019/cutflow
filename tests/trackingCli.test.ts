import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse } from '../src/cli/args'
import { execute } from '../src/cli/commands'
import { Outputs } from '../src/cli/io'
import { jobsCommand } from '../src/cli/jobs'
import { load } from '../src/cli/projects'
import { checkProject } from '../src/core/document'
import { TrackingGapError } from '../src/core/trackingFollow'
import type { TrackingKey } from '../src/core/tracking'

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
      params: {
        source: string
        keys: TrackingKey[]
        start?: number
        end?: number
        target: string
        id?: string
      }
    }
  } finally {
    await out.clean()
  }
}

const edit = (file: string, ...steps: unknown[]) => cli('edit', file, '--steps', JSON.stringify(steps))
const track = (file: string, params: unknown, ...args: string[]) =>
  cli(
    'creative',
    file,
    'tracking',
    '--params',
    typeof params === 'string' ? params : JSON.stringify(params),
    ...args,
  )
const timeline = async (file: string) => checkProject((await load(file, signal)).project)

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-tracking-'))
  const saved = { ...process.env }
  t.after(async () => {
    process.env = saved
    await rm(dir, { recursive: true, force: true })
  })
  const file = join(dir, 'private-source.cutflow')
  const copy = join(dir, '跟踪.cutflow')
  const locked = join(dir, '锁轨.cutflow')
  await cli('create', file, 'samples/veo_sea.mp4', '--ratio', '16:9')
  await edit(file, { kind: 'split', start: 1.5 }, { kind: 'speed', start: 1.5, end: 7.5, value: 2 })
  process.env.CUTFLOW_LLM_URL = 'https://tracking.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'tracking-fixture'
  delete process.env.CUTFLOW_LLM_KEY
  const frames = Array.from({ length: 8 }, (_, i) => ({ id: i + 1 }))
  const fetch = t.mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
    assert.equal(String(url), 'https://tracking.invalid/v1/chat/completions')
    const body = JSON.parse(String(init.body))
    assert.equal(body.model, 'tracking-fixture')
    const [prompt, ...images] = body.messages[1].content
    assert.deepEqual(JSON.parse(prompt.text), { subject: '海浪', frames })
    assert.equal(images.length, 8)
    for (const image of images) {
      assert.equal(image.type, 'image_url')
      assert.match(image.image_url.url, /^data:image\/jpeg;base64,\/9j\//)
    }
    const centers = frames.map(({ id }) => ({ id, x: 20 + id * 5, y: 50 }))
    return Response.json({ choices: [{ message: { content: JSON.stringify({ centers }) } }] })
  })
  return { dir, file, copy, locked, fetch }
}

test('tracking CLI points to the affected output seconds without modifying the project or returning a partial edit', async (t) => {
  const { file, fetch } = await fixture(t)
  const before = await readFile(file)
  const centers = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, x: i ? 50 : null, y: i ? 50 : null }))
  fetch.mock.mockImplementationOnce(() =>
    Response.json({ choices: [{ message: { content: JSON.stringify({ centers }) } }] }),
  )
  await assert.rejects(track(file, { clip: 2, subject: '海浪', start: 2, end: 4 }, '--allow-remote'), (e) => {
    assert(e instanceof TrackingGapError)
    assert.equal(e.reviewRanges.length, 1)
    const gap = e.reviewRanges[0]
    assert.equal(gap.at, 2)
    assert.equal(gap.start, 2)
    assert(gap.end > 2 && gap.end < 2.5)
    return true
  })
  assert.deepEqual(await readFile(file), before)
})

test('tracking CLI scopes a mask to the selected output interval, rejects stale reviews and applies the reviewed edit offline', async (t) => {
  const { dir, file, copy, locked, fetch } = await fixture(t)
  const original = await readFile(file, 'utf8')
  const input = {
    clip: 2,
    subject: '海浪',
    target: 'mosaic',
    width: 25,
    height: 30,
    strength: 28,
    start: 2,
    end: 4,
  }
  await assert.rejects(track(file, input), { code: 'REMOTE_DENIED' })
  await assert.rejects(track(file, input, '--allow-remote', '--apply'), /先生成并检查/)
  await cli('settings', file, '--locks', 'effect', '-o', locked)
  await assert.rejects(track(locked, input, '--allow-remote'), /锁定/)
  for (const bad of [
    { clip: 0 },
    { clip: 3 },
    { target: 'other' },
    { start: 1 },
    { end: undefined },
    { width: -1 },
    { strength: 500 },
    { subject: '' },
  ]) {
    await assert.rejects(track(file, { ...input, ...bad }, '--allow-remote'))
  }
  assert.equal(fetch.mock.callCount(), 0)

  const { applied, revision, params } = await track(file, input, '--allow-remote')
  assert.equal(applied, false)
  assert.match(params.source, /^[a-f0-9]{64}$/)
  assert.equal(params.target, 'mosaic')
  assert.deepEqual([params.start, params.end], [2, 4])
  assert.equal(params.keys.length, 8)
  assert.deepEqual(params.keys[0], { time: 0, x: 25, y: 50, auto: true })
  assert(params.keys.every((k) => k.auto && k.time >= 0 && k.time < 2))
  assert.equal(params.keys.at(-1)!.x, 60)
  assert.doesNotMatch(JSON.stringify(params), /private-|veo_sea|base64|海浪/)
  assert.equal(await readFile(file, 'utf8'), original)
  const plan = join(dir, 'approved.json')
  await writeFile(plan, JSON.stringify(params))
  delete process.env.CUTFLOW_LLM_URL
  await assert.rejects(track(file, { ...params, source: '0'.repeat(64) }, '--apply'), { code: 'CONFLICT' })
  await assert.rejects(track(file, { ...params, start: 2.5 }, '--apply'), { code: 'CONFLICT' })
  await assert.rejects(track(file, { ...params, target: 'blur' }, '--apply'), { code: 'CONFLICT' })
  await assert.rejects(track(file, { ...params, keys: [{ time: 3, x: 20, y: 50 }] }, '--apply'))
  const result = await track(file, '@' + plan, '--apply', '--if-revision', String(revision), '-o', copy)
  assert.equal(result.applied, true)
  assert.equal(result.revision, revision + 1)
  const mask = (await timeline(copy)).effects![0]
  assert.deepEqual(
    [mask.effect, mask.start, mask.end, mask.params?.width, mask.params?.height, mask.params?.block],
    ['mosaic', 2, 4, 25, 30, 28],
  )
  assert.deepEqual(mask.tracking!.keys, params.keys)
  await cli('undo', copy)
  assert.equal((await timeline(copy)).effects?.length ?? 0, 0)
  await assert.rejects(track(copy, '@' + plan, '--apply'), { code: 'CONFLICT' })
  const keys = [
    { time: 0, x: 29, y: 70 },
    { time: 2, x: 62, y: 35 },
  ]
  await edit(copy, { kind: 'tracking', clip: 2, target: 'blur', start: 2, end: 4, strength: 17, keys })
  const blur = (await timeline(copy)).effects![0]
  assert.equal(blur.params?.sigma, 17)
  assert.deepEqual(blur.tracking!.keys, keys)

  const workflow = join(dir, 'workflow.json')
  const batch = join(dir, '批量.cutflow')
  async function run(reviewed: unknown) {
    const tasks = [{ task: 'creative', kind: 'tracking', params: reviewed }]
    await writeFile(workflow, JSON.stringify({ jobs: [{ source: file, project: batch, tasks }] }))
    return cli('workflow', 'run', workflow)
  }
  await assert.rejects(run(input), /已审阅/)
  await assert.rejects(run({ ...params, source: undefined }), /已审阅|source/)
  await run(params)
  assert.deepEqual((await timeline(batch)).effects![0].tracking!.keys, params.keys)
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal(fetch.mock.callCount(), 1)
})

test('tracking CLI corrects a looping GIF without replacing manual keys and refuses invalid or locked layer IDs before sending', async (t) => {
  const { file, copy, locked, fetch } = await fixture(t)
  await cli('import', file, 'resources/stickers/heart.gif', '--role', 'sticker')
  const layer = { sticker: true, track: 2, x: 50, y: 50, scale: 20, rotation: 0, opacity: 100 }
  const step = { kind: 'tracking', clip: 2, target: 'sticker', id: 'private-sticker' }
  const manual = { time: 0, x: 18, y: 35 }
  await edit(
    file,
    { kind: 'overlay', id: step.id, assetId: '@2', start: 1.5, end: 7.5, layer },
    { ...step, keys: [manual] },
  )
  const original = await readFile(file, 'utf8')
  const input = { clip: 2, target: 'sticker', id: step.id, subject: '海浪' }
  await cli('settings', file, '--locks', 'layer-2', '-o', locked)
  await assert.rejects(track(locked, input, '--allow-remote'), /锁定/)
  await assert.rejects(edit(locked, { ...step, keys: [manual] }), /锁定/)
  await assert.rejects(track(file, { ...input, width: 30 }, '--allow-remote'), /遮挡参数/)
  for (const id of [undefined, 'missing'])
    await assert.rejects(track(file, { ...input, id }, '--allow-remote'))
  for (const bad of [{ time: -1 }, { x: 101 }, { time: 4 }])
    await assert.rejects(edit(file, { ...step, keys: [{ ...manual, ...bad }] }))
  assert.equal(fetch.mock.callCount(), 0)
  const { params } = await track(file, input, '--allow-remote')
  assert.equal(params.id, step.id)
  assert.deepEqual(params.keys[0], manual)
  assert.equal(params.keys.length, 8)
  assert(params.keys.slice(1).every((k) => k.auto))
  delete process.env.CUTFLOW_LLM_URL
  await track(file, params, '--apply', '-o', copy)
  const { overlays } = await timeline(copy)
  assert.equal(overlays!.length, 1)
  assert.deepEqual(overlays![0].layer, { ...layer, keys: params.keys })
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal(fetch.mock.callCount(), 1)
})
