import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse } from '../src/cli/args'
import { execute } from '../src/cli/commands'
import { Outputs } from '../src/cli/io'
import { taskSteps } from '../src/cli/pipeline'
import { load } from '../src/cli/projects'
import { creative } from '../src/cli/creative'
import type { MediaHit, SearchSpan } from '../src/core/mediaSearch'
import { run } from '../src/desktop/media/runtime'
import { clearAnalysisCache } from '../src/desktop/transcriptCache'

const signal = AbortSignal.timeout(90_000)
async function cli(...argv: string[]) {
  const args = parse(argv)
  if (!args.args) throw Error('missing command')
  const out = new Outputs(signal)
  try {
    const result = await execute(args, {
      out,
      signal,
      dry: false,
      remote: args.flag('allow-remote'),
      progress: () => {},
    })
    await out.commit()
    return result
  } finally {
    await out.clean()
  }
}
type Coverage = {
  ref: string
  name: string
  shots: number
  speech: number
  shotRanges: SearchSpan[]
  speechRanges: SearchSpan[]
}
type Search = {
  applied: boolean
  hits: (MediaHit & { ref: string; name: string })[]
  params: { source: string; picks: (SearchSpan & { ref: string; id: string })[] }
  total: number
  coverage: Coverage[]
}
const find = (file: string, params: unknown, ...args: string[]) =>
  cli(
    'creative',
    file,
    'find',
    '--params',
    typeof params === 'string' ? params : JSON.stringify(params),
    ...args,
  ) as Promise<Search>
const index = (file: string, kind: string, ...args: string[]) =>
  cli(
    'creative',
    file,
    'index',
    '--params',
    JSON.stringify({ assetId: '@2', part: 0, kind }),
    ...args,
  ) as Promise<{ cached: boolean; coverage: Coverage }>

async function staging(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-跨素材检索-'))
  const saved = { ...process.env }
  t.after(async () => {
    process.env = saved
    await rm(dir, { recursive: true, force: true })
  })
  const cache = join(dir, '私有缓存')
  process.env.CUTFLOW_ANALYSIS_DIR = cache
  process.env.CUTFLOW_LLM_URL = 'https://model.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'fixture'
  process.env.CUTFLOW_ASR_URL = 'https://asr.invalid/v1'
  delete process.env.CUTFLOW_WHISPER_MODEL
  delete process.env.CUTFLOW_LLM_KEY
  delete process.env.CUTFLOW_ASR_KEY
  const video = join(dir, 'private-library.mp4')
  await run('ffmpeg', [
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=160x90:d=3:r=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=600:duration=3',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    video,
  ])
  const file = join(dir, '工程.cutflow')
  await cli('create', file, 'samples/veo_sea.mp4')
  await cli('import', file, video, '--library')
  const srt = join(dir, 'text.srt')
  await writeFile(
    srt,
    '1\n00:00:01,000 --> 00:00:02,000\n登录后看这里\n\n2\n00:00:03,000 --> 00:00:04,000\n登录第二台设备\n',
  )
  await cli('import-srt', file, srt)
  const original = await readFile(file, 'utf8')
  return { dir, cache, video, file, original }
}

test('CLI indexes only authorized source media, then finds and inserts reviewed spans without a provider or cache', async (t) => {
  const { dir, file, cache, original } = await staging(t)
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
    calls.push(url.hostname)
    if (url.hostname === 'asr.invalid') {
      const body = init.body as FormData
      const upload = body.get('file') as File
      assert.equal(upload.name, 'audio.wav')
      assert(upload.size > 1000)
      return Response.json({
        segments: [{ start: 0.25, end: 1.5, text: '登录后打开配置', speaker: '张老师' }],
      })
    }
    assert.equal(url.hostname, 'model.invalid')
    const body = String(init.body)
    assert.doesNotMatch(body, /private-library|\.mp4|登录|台词/)
    assert.match(body, /data:image\/jpeg;base64,/)
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ descriptions: [{ id: 1, text: '设置界面' }] }) } }],
    })
  })
  for (const kind of ['shot', 'speech']) {
    await assert.rejects(index(file, kind), { code: 'REMOTE_DENIED', exit: 4 })
    await assert.rejects(index(file, kind, '--apply', '--allow-remote'), { code: 'USAGE' })
  }
  const before = await find(file, { query: '登录' })
  assert.equal(before.total, 2)
  assert.equal(before.applied, false)
  assert.equal(before.coverage.length, 2)
  assert.deepEqual(before.coverage[0].speechRanges, [
    { start: 1, end: 2 },
    { start: 3, end: 4 },
  ])
  assert.equal(before.coverage[1].speech, 0)
  assert.deepEqual(calls, [])
  const visual = await index(file, 'shot', '--allow-remote')
  assert.equal(visual.cached, true)
  assert.deepEqual(visual.coverage.shotRanges, [{ start: 0, end: 3 }])
  assert.equal((await find(file, { query: '讲到登录时展示设置界面' })).total, 0)
  const spoken = await index(file, 'speech', '--allow-remote')
  assert.deepEqual(spoken.coverage.speechRanges, [{ start: 0, end: 3 }])
  assert.equal(spoken.coverage.shots, 1)
  assert.equal(spoken.coverage.speech, 1)
  assert.deepEqual(await index(file, 'speech'), spoken)
  const search = await find(file, { query: '讲到登录时展示设置界面' })
  assert.equal(search.total, 1)
  assert.deepEqual(
    search.hits.map((h) => [h.ref, h.start, h.end, h.speaker, h.shot, h.speech]),
    [['@2', 0.25, 1.5, '张老师', '设置界面', '登录后打开配置']],
  )
  assert.equal((await find(file, { kind: 'speech', assetIds: ['@2'], query: '00:01' })).total, 1)
  assert.equal((await find(file, { kind: 'shot', query: '设置界面', assetIds: ['@1'] })).total, 0)
  const all = await find(file, { query: '登录', kind: 'speech' })
  assert.equal(all.total, 3)
  assert.doesNotMatch(JSON.stringify(all.params), /private|登录|mp4|base64|张老师/)
  const page = await find(file, { query: '登录', kind: 'speech', offset: 1, limit: 1 })
  assert.equal(page.total, 3)
  assert.deepEqual(page.hits, [all.hits[1]])
  assert.deepEqual(page.params.picks, [all.params.picks[1]])
  const { source, picks } = all.params
  const selected = {
    source,
    picks: [picks.find((p) => p.ref === '@2'), picks.find((p) => p.ref === '@1' && p.start === 1)],
  }
  const plan = join(dir, '挑选.json')
  const copy = join(dir, '追加.cutflow')
  await writeFile(plan, JSON.stringify(selected))
  await clearAnalysisCache(cache)
  assert.equal((await find(file, { query: '登录' })).total, 2)
  await find(file, '@' + plan, '--apply', '-o', copy)
  const saved = await load(copy, signal)
  assert.deepEqual(
    saved.project.sequence,
    saved.project.assets.map((a) => a.id).concat(saved.project.assets[0].id),
  )
  assert.deepEqual(saved.project.ranges?.slice(-2), [
    { in: 0.25, out: 1.5 },
    { in: 1, out: 2 },
  ])
  assert.equal(saved.project.transcript?.length, 2)
  await cli('undo', copy)
  assert.equal((await load(copy, signal)).project.sequence.length, 1)
  await assert.rejects(find(copy, selected, '--apply'), { code: 'CONFLICT' })
  await find(file, { ...search.params, at: 2.5 }, '--apply', '-o', join(dir, '插入.cutflow'))
  const inserted = (await load(join(dir, '插入.cutflow'), signal)).project
  assert.deepEqual(inserted.ranges?.slice(0, 2), [
    { in: 0, out: 2.5 },
    { in: 0.25, out: 1.5 },
  ])
  assert.equal(await readFile(file, 'utf8'), original)
  assert.deepEqual(calls, ['model.invalid', 'asr.invalid'])
})

test('CLI rejects mixed, changed, locked and unreviewed hits, and job files cannot trigger indexing', async (t) => {
  const { file, original } = await staging(t)
  const calls = t.mock.method(globalThis, 'fetch', () => assert.fail('unapproved request'))
  const p = (await load(file, signal)).project
  const review = (data: Record<string, unknown>) => creative(p, 'find', data, signal, false, () => {}, true)
  for (const data of [
    { kind: 'alll' },
    { assetIds: [] },
    { assetIds: ['@1', '@1'] },
    { limit: 201 },
    { offset: -1 },
    { query: 3 },
    { at: 2 },
  ]) {
    await assert.rejects(review(data), { code: 'USAGE' })
  }
  await assert.rejects(find(file, { query: '登录' }, '--apply'), { code: 'USAGE' })
  await assert.rejects(index(file, 'wrong'), { code: 'USAGE' })
  const { params } = await find(file, { query: '登录' })
  await assert.rejects(review({ ...params, query: 'hello' }), { code: 'USAGE' })
  await assert.rejects(review({ ...params, picks: [] }), { code: 'USAGE' })
  await assert.rejects(review({ ...params, picks: [{ ...params.picks[0], start: 0 }] }), { code: 'CONFLICT' })
  await assert.rejects(review({ ...params, picks: [{ ...params.picks[0], ref: '@2' }] }), {
    code: 'CONFLICT',
  })
  await assert.rejects(review({ ...params, at: 500 }), { code: 'USAGE' })
  assert.equal(await readFile(file, 'utf8'), original)
  await cli('settings', file, '--locks', 'video')
  const protectedFile = await readFile(file, 'utf8')
  const locked = await find(file, { query: '登录' })
  assert.equal(locked.total, 2)
  await assert.rejects(find(file, locked.params, '--apply'), /锁定/)
  assert.equal(await readFile(file, 'utf8'), protectedFile)
  assert.throws(
    () =>
      taskSteps(
        { tasks: [{ task: 'creative', kind: 'index', params: { assetId: '@2', kind: 'shot' } }] },
        true,
      ),
    /已审阅/,
  )
  assert.equal(calls.mock.callCount(), 0)
})

test('a source touched while the provider is responding cannot acquire a stale shot index', async (t) => {
  const { file, video } = await staging(t)
  t.mock.method(globalThis, 'fetch', async () => {
    await utimes(video, 1, 1)
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ descriptions: [{ id: 1, text: '旧画面' }] }) } }],
    })
  })
  await assert.rejects(index(file, 'shot', '--allow-remote'), /已变化/)
  assert.equal((await find(file, { kind: 'shot' })).total, 0)
})
