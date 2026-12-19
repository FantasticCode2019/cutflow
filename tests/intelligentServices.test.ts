import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Connections, serviceURL } from '../src/desktop/connections'
import { ModelConfig } from '../src/desktop/modelSettings'
import { mcpTool, jsonTool, parseArguments, speechFile } from '../src/desktop/externalTools'
import { createIntelligence } from '../src/desktop/aiTasks'
import { estimateSpace } from '../src/desktop/exportSpace'
import { reviewPlan } from '../src/core/planReview'
import { blank } from '../src/core/document'
import { briefRequest } from '../src/core/modelBrief'
import { parseBrief, roughCut } from '../src/core/roughCut'
import { checkRequest, checkReply } from '../src/desktop/ipc/validation'
import type { Project } from '../src/core/types'
const vault = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s).reverse(),
  decryptString: (b: Buffer) => Buffer.from(b).reverse().toString(),
}
const signal = new AbortController().signal
const remote = {
  id: 'r',
  title: 'Test',
  url: 'https://sample.invalid/mcp',
  model: 'x',
  voice: 'one',
  kind: 'mcp' as const,
  key: 'secret',
}

test('platform storage migrates legacy secrets atomically, binds URLs and supports removal', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'services-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'cutflow.env')
  const raw = 'CUTFLOW_LLM_URL=https://a.invalid\nCUTFLOW_LLM_MODEL=alpha\nCUTFLOW_LLM_KEY=sensitive\n'
  await writeFile(file, raw)
  const load = (s: string, allow = true) =>
    new ModelConfig(file, s, {}, { cli: '', model: '' }, {}, { ...vault, isEncryptionAvailable: () => allow })
  let cfg = load(raw, false)
  await assert.rejects(cfg.save(cfg.view().revision, cfg.view().draft, true), /钥匙串/)
  assert.equal(await readFile(file, 'utf8'), raw)
  cfg = load(raw)
  assert(cfg.view().plaintext)
  await cfg.save(cfg.view().revision, cfg.view().draft, true)
  const saved = await readFile(file, 'utf8')
  assert(!saved.includes('sensitive'))
  assert(load(saved.replace('a.invalid', 'b.invalid')).view().unavailable)
  const lockedEnv: Record<string, string> = {}
  const locked = new ModelConfig(file, saved, {}, { cli: '', model: '' }, lockedEnv, {
    ...vault,
    isEncryptionAvailable: () => false,
  })
  assert(locked.view().unavailable)
  assert.equal(lockedEnv.CUTFLOW_LLM_URL, undefined)
  assert.throws(() => locked.connection(locked.view().revision, 'llm', locked.view().draft.llm), /不可读/)
  cfg = load(saved)
  const { revision, draft } = cfg.view()
  assert.equal(cfg.connection(revision, 'llm', draft.llm).key, 'sensitive')
  await cfg.save(revision, { ...draft, llm: { ...draft.llm, key: null } })
  assert(!load(await readFile(file, 'utf8')).view().llm.hasKey)
})
test('additional services are isolated, endpoint changes do not transfer tokens', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'connectors-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'connections.json')
  const store = new Connections(file, vault)
  await store.change('', { ...remote, id: '' })
  const entries = await store.list()
  checkReply('connections', { entries })
  assert(entries[0].hasKey)
  assert(!JSON.stringify(entries).includes('secret'))
  assert(!(await readFile(file, 'utf8')).includes('secret'))
  const { id } = entries[0]
  assert.equal((await store.get(id)).key, 'secret')
  await assert.rejects(store.change(id, { ...entries[0], url: 'https://other.invalid' }), /重新输入/)
  await store.change(id, { ...entries[0], url: 'https://other.invalid', key: null })
  assert.equal((await store.get(id)).key, '')
  await store.change(id)
  assert.deepEqual(await store.list(), [])
  assert.equal(serviceURL('tts', 'http://localhost:5000/v1'), 'http://localhost:5000/v1/audio/speech')
  for (const u of [
    'file:///tmp/x',
    'https://user@host.xyz',
    'http://some.invalid',
    'https://test.invalid?auth=token',
  ])
    assert.throws(() => serviceURL('json', u))
  assert.throws(() => checkRequest('connections', [{ action: 'invoke', id: 'r', input: 1 }]))
  assert.throws(() => checkReply('connections', { entries: [{ ...remote, hasKey: true }] }))
  assert.throws(() => parseArguments('[]'))
})
test('Streamable HTTP initializes, paginates, handles SSE, correlates replies and closes sessions', async (t) => {
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, req: RequestInit) => {
    assert.equal(url, remote.url)
    assert.equal(req.redirect, 'error')
    const headers = new Headers(req.headers)
    assert.equal(headers.get('authorization'), 'Bearer secret')
    if (req.method === 'DELETE') {
      calls.push('end')
      return new Response(null, { status: 204 })
    }
    const { method, id, params } = JSON.parse(req.body as string)
    calls.push(method)
    if (method === 'initialize')
      return Response.json(
        { id, jsonrpc: '2.0', result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } },
        { headers: { 'Mcp-Session-Id': 'abc' } },
      )
    assert.equal(headers.get('MCP-Protocol-Version'), '2025-06-18')
    assert.equal(headers.get('Mcp-Session-Id'), 'abc')
    if (!id) return new Response(null, { status: 202 })
    if (method === 'tools/list') {
      const result = params.cursor
        ? { tools: [] }
        : { tools: [{ name: 'search', inputSchema: { type: 'object' } }], nextCursor: 'x' }
      return new Response(
        'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: ' +
          JSON.stringify({ jsonrpc: '2.0', id, result }) +
          '\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
    assert.deepEqual(params, { name: 'search', arguments: { q: 'test' } })
    return Response.json({ id, jsonrpc: '2.0', result: { structuredContent: { ok: 1 } } })
  })
  const { tools } = await mcpTool(remote, signal)
  assert.equal(tools?.[0].name, 'search')
  assert.deepEqual(calls, ['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'end'])
  const { output } = await mcpTool(remote, signal, { name: 'search', arguments: { q: 'test' } })
  assert.deepEqual(JSON.parse(output!), { ok: 1 })
  assert.equal(calls.at(-1), 'end')
})
test('JSON and TTS services use only selected arguments, reject invalid audio and redirects', async (t) => {
  const sent: object[] = []
  t.mock.method(globalThis, 'fetch', async (_: string, req: RequestInit) => {
    assert.equal(req.redirect, 'error')
    const v = JSON.parse(req.body as string)
    sent.push(v)
    return Response.json({ ok: true })
  })
  assert.equal(JSON.parse(await jsonTool(remote, { n: 2 }, signal)).ok, true)
  await assert.rejects(speechFile(remote, '台词', signal), /MP3/)
  assert.deepEqual(sent, [{ n: 2 }, { input: '台词', model: 'x', voice: 'one', response_format: 'mp3' }])
})
test('intelligence shares a single configured model, scopes visual consent and rejects invalid results', async (t) => {
  const saved = { ...process.env }
  t.after(() => {
    process.env = saved
  })
  process.env.CUTFLOW_LLM_URL = 'https://llm.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'chosen'
  let consent = 0,
    calls = 0
  const run = createIntelligence(async () => ++consent !== 1)
  t.mock.method(globalThis, 'fetch', async (url: URL, req: RequestInit) => {
    calls++
    const body = JSON.parse(req.body as string)
    assert.equal(String(url), 'https://llm.invalid/v1/chat/completions')
    assert.equal(body.model, 'chosen')
    if (calls < 3) assert.equal(body.messages[1].content[1].type, 'image_url')
    return Response.json({ choices: [{ message: { content: calls === 4 ? '[]' : '{"ids":[1]}' } }] })
  })
  const data = {
    frames: [{ id: 1 }],
    images: ['data:image/jpeg;base64,AAAA'],
    totalFrames: 2,
    batchId: 'a'.repeat(36),
  }
  await assert.rejects(run('scenes', data, signal), /取消/)
  assert.equal(calls, 0)
  await run('scenes', data, signal)
  await run('scenes', data, signal)
  assert.equal(consent, 2)
  await run('scenes', data, signal)
  assert.equal(consent, 3)
  await assert.rejects(run('retakes', {}, signal), /JSON/)
  await assert.rejects(run('unknown', {}, signal), /不可用/)
  await assert.rejects(run('beats', data, signal), /图片/)
})
test('space forecast includes staging, selection duration and an extra batch copy', () => {
  const short = estimateSpace([10], 1080)
  const long = estimateSpace([100], 1080)
  const batch = estimateSpace([50, 50], 1080, undefined, true)
  assert(short.required < long.required)
  assert.equal(batch.output, long.output)
  assert(batch.temporary > long.temporary)
})
function project(): Project {
  return {
    ...blank(),
    sequence: ['v'],
    assets: [
      {
        id: 'v',
        name: 'video',
        url: '',
        kind: 'video',
        duration: 6,
        path: '/video.mp4',
        width: 1280,
        height: 720,
        hasAudio: true,
        fps: 30,
      },
    ],
    transcript: [
      { id: 'one', text: '第一句', start: 0, end: 3 },
      { id: 'two', text: '第二句', start: 3, end: 6 },
    ],
  }
}
test('LLM rough cuts honor selected IDs, reject over-budget or invented IDs', () => {
  const p = project()
  const brief = parseBrief('精简到3秒，保留产品演示重点')!
  const { payload, decode } = briefRequest(p, brief)
  assert(!JSON.stringify(payload).includes('/video.mp4'))
  assert.throws(() => decode({ ids: [0, 1] }))
  assert.throws(() => decode({ ids: [3] }))
  const plan = roughCut(p, brief, [], decode({ ids: [1] }))
  assert.equal(plan.operations.find((op) => op.kind === 'cut')?.start, 0)
})
test('plan review does not mutate the project, detects locked content and prevents a conflicting resume', () => {
  const p = project()
  p.operations = [{ id: 'a', kind: 'cut', status: 'pending', start: 0, end: 2 }]
  const raw = JSON.stringify(p)
  assert.equal(reviewPlan(p).rows[0].kind, '保留')
  assert.equal(JSON.stringify(p), raw)
  assert(reviewPlan({ ...p, trackLocks: ['video'] }).conflict)
  assert(reviewPlan({ ...p, operations: [{ ...p.operations[0], end: 6 }] }).conflict)
})
