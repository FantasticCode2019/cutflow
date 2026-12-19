import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { translationCues, translationLanguages } from '../src/core/captionTranslation'
import { blank } from '../src/core/document'
import { compile } from '../src/core/timeline'
import { captionOps } from '../src/core/transcript'
import { translateCaptions } from '../src/desktop/translation'

const signal = new AbortController().signal
const yes = async () => true
const ignore = () => {}
function response(body: unknown, finish = 'stop') {
  const content = typeof body === 'string' ? body : JSON.stringify(body)
  return Response.json({ choices: [{ message: { content }, finish_reason: finish }] })
}

function mock(t: TestContext, send: (request: RequestInit) => Promise<Response>) {
  const saved = { ...process.env }
  const settings = {
    CUTFLOW_LLM_URL: 'http://127.0.0.1:8484/private/path?apiSecret=hidden',
    CUTFLOW_LLM_KEY: 'test-credential',
    CUTFLOW_LLM_MODEL: 'test-model',
  }
  Object.assign(process.env, settings)
  t.after(() => {
    for (const key of Object.keys(settings)) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })
  return t.mock.method(globalThis, 'fetch', (_: unknown, init: RequestInit) => send(init))
}

test('eligible model translations skip hidden and partially cut cues but span retained speed edits', () => {
  const project = blank()
  project.assets = [
    {
      id: 'v',
      name: 'private',
      path: 'private.mp4',
      url: '',
      kind: 'video',
      duration: 7,
      width: 320,
      height: 180,
      hasAudio: true,
      fps: 30,
    },
  ]
  project.sequence = ['v']
  project.transcript = [
    [0, 1],
    [1, 2.1],
    [2, 3],
    [2.8, 4],
    [4, 5],
    [5, 6],
    [6, 7],
  ]
    .map(([start, end], i) => ({ id: String(i), start, end, text: 'row' + i }))
    .reverse()
  const captions = captionOps(project.transcript)
  captions[1].status = 'disabled'
  project.operations = [
    ...captions,
    { id: 'skip', kind: 'cut', start: 2, end: 3, status: 'applied' },
    { id: 'speed', kind: 'speed', start: 0.25, end: 0.75, status: 'applied', value: 2 },
  ]
  assert.deepEqual(
    translationCues(project, compile(project)).map((c) => c.text),
    ['row0', 'row4', 'row6'],
  )
  assert.equal(project.transcript[0].text, 'row6')
})

test('translation confirmation includes destination, model and size but never secrets or source text', async (t) => {
  const fetch = mock(t, async () => response({}))
  for (const language of Object.keys(translationLanguages)) {
    const result = await translateCaptions(['private-line'], language, signal, ignore, async (detail) => {
      assert.match(detail, /127\.0\.0\.1:8484/)
      assert.match(detail, /test-model/)
      assert.match(detail, /1 句/)
      assert.doesNotMatch(detail, /private|hidden|credential/)
      return false
    })
    assert.equal(result, null)
  }
  await assert.rejects(
    translateCaptions(['line'], 'de', signal, ignore, async () => {
      process.env.CUTFLOW_LLM_URL = 'http://localhost:9999'
      return true
    }),
    /已更改/,
  )
  assert.equal(fetch.mock.callCount(), 0)
})

test('invalid IPC requests never prompt or contact a service', async (t) => {
  const fetch = mock(t, async () => response({}))
  const confirm = t.mock.fn(yes)
  for (const lines of [
    [],
    [' '],
    [null],
    [42],
    ['a\0b'],
    ['x'.repeat(1801)],
    new Array(20001).fill('x'),
    'a',
  ]) {
    await assert.rejects(translateCaptions(lines as string[], 'es', signal, ignore, confirm), /字幕/)
  }
  for (const lang of ['', 'constructor', '__proto__', 'en; override']) {
    await assert.rejects(translateCaptions(['hi'], lang, signal, ignore, confirm), /语言/)
  }
  process.env.CUTFLOW_LLM_URL = 'http://example.invalid'
  await assert.rejects(translateCaptions(['hi'], 'fr', signal, ignore, confirm), /HTTPS/)
  delete process.env.CUTFLOW_LLM_URL
  await assert.rejects(translateCaptions(['hi'], 'fr', signal, ignore, confirm), /配置/)
  assert.equal(confirm.mock.callCount(), 0)
  assert.equal(fetch.mock.callCount(), 0)
})

test('only the target and plain subtitle strings are batched, and shuffled rows are mapped by local index', async (t) => {
  const lines = [...Array.from({ length: 25 }, (_, i) => '原文' + i), '甲'.repeat(1800), '尾\n声']
  const progress: string[] = []
  const payloads: unknown[] = []
  const fetch = mock(t, async (init) => {
    const request = JSON.parse(String(init.body))
    const payload = JSON.parse(request.messages[1].content)
    payloads.push(payload)
    return response({
      translations: payload.lines
        .map((text: string, index: number) => ({ index, text: '訳 ' + text }))
        .reverse(),
    })
  })
  const result = await translateCaptions(lines, 'ja', signal, (msg) => progress.push(msg), yes)
  assert.deepEqual(
    payloads,
    [lines.slice(0, 24), [lines[24]], [lines[25]], [lines[26]]].map((lines) => ({ target: 'ja', lines })),
  )
  assert.deepEqual(
    result,
    lines.map((text) => '訳 ' + text),
  )
  assert.equal(progress.length, 4)
  assert.match(progress[3], /日语.+4 \/ 4/)
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal((url as URL).pathname, '/private/path/chat/completions')
  assert.equal(init?.redirect, 'error')
  assert.doesNotMatch(String(init?.body), /test-credential|hidden/)
})

test('invalid, duplicate, missing, oversized and partial translations fail without leaking model output', async (t) => {
  const valid = { index: 0, text: 'private-answer' }
  let reply: Response
  mock(t, async () => reply)
  for (const bad of [
    'private-answer',
    {},
    { translations: [valid], edits: [] },
    { translations: [valid, valid] },
    { translations: [null] },
    ...[
      { index: '0' },
      { index: 1 },
      { index: -1 },
      { text: '' },
      { text: 100 },
      { text: 'a\0b' },
      { text: 'x'.repeat(6001) },
      { op: 'cut' },
    ].map((p) => ({ translations: [{ ...valid, ...p }] })),
  ]) {
    reply = response(bad)
    await assert.rejects(
      translateCaptions(['line'], 'fr', signal, ignore, yes),
      /^Error: 模型返回的译文格式或句数不匹配，请重试。现有译文已保留。$/,
    )
  }
  reply = response({ translations: [valid, valid] })
  await assert.rejects(translateCaptions(['a', 'b'], 'fr', signal, ignore, yes), /不匹配/)
  reply = response({ translations: [valid] }, 'length')
  await assert.rejects(translateCaptions(['a'], 'fr', signal, ignore, yes), /未完成/)
  reply = new Response('private-answer', { status: 429 })
  await assert.rejects(
    translateCaptions(['a'], 'fr', signal, ignore, yes),
    (e) => e instanceof Error && e.message.includes('429') && !e.message.includes('private-answer'),
  )
})

test('cancellation during consent or a request prevents later requests and discards late responses', async (t) => {
  const task = new AbortController()
  const before = new AbortController()
  const fetch = mock(t, async () => {
    task.abort()
    return response({ translations: [{ index: 0, text: 'late' }] })
  })
  await assert.rejects(
    translateCaptions(['x'], 'de', before.signal, ignore, async () => {
      before.abort()
      return true
    }),
    { name: 'AbortError' },
  )
  assert.equal(fetch.mock.callCount(), 0)
  await assert.rejects(translateCaptions(['x'.repeat(1800), 'y'], 'de', task.signal, ignore, yes), {
    name: 'AbortError',
  })
  assert.equal(fetch.mock.callCount(), 1)
})
