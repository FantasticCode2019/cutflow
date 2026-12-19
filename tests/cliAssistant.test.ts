import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { assist } from '../src/cli/assistant'
import { blank, checkProject } from '../src/core/document'
import type { Project } from '../src/core/types'
import { captionOps } from '../src/core/transcript'
import { binary, probe } from '../src/desktop/media'

const signal = new AbortController().signal
const quiet = () => {}
const prompt = '剪辑成 2 秒的产品演示，加字幕'
function source(): Project {
  return {
    ...blank(),
    assets: [
      {
        kind: 'video',
        name: 'private.mov',
        id: 'secret-file',
        path: '/private.mov',
        url: '',
        duration: 4,
        width: 1280,
        height: 720,
        hasAudio: true,
        fps: 30,
      },
    ],
    sequence: ['secret-file'],
    transcript: [
      { id: 'greeting', text: '您好', start: 0, end: 1 },
      { id: 'demo', text: '点击演示', start: 1, end: 3 },
      { id: 'end', text: '谢谢', start: 3, end: 4 },
    ],
  }
}

function services(
  t: TestContext,
  reply: (init: RequestInit) => Response = () => {
    throw Error('unexpected request')
  },
) {
  const saved = { ...process.env }
  t.after(() => {
    process.env = saved
  })
  delete process.env.CUTFLOW_WHISPER_MODEL
  process.env.CUTFLOW_ASR_URL = 'https://asr.invalid/v1'
  process.env.CUTFLOW_LLM_URL = 'https://llm.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'mock'
  delete process.env.CUTFLOW_LLM_KEY
  delete process.env.CUTFLOW_ASR_KEY
  return t.mock.method(globalThis, 'fetch', (_: URL, init: RequestInit) => reply(init))
}

function answer(data: unknown) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(data) } }] })
}

test('CLI assistant validates remote consent, local-only rough cuts, parameters and preflight locks before any requests', async (t) => {
  const fetch = services(t)
  const p = source()
  const denied = { code: 'REMOTE_DENIED', exit: 4 }
  await assert.rejects(assist(p, 'transcribe', {}, signal, false, quiet), denied)
  await assert.rejects(assist(p, 'plan', { prompt }, signal, false, quiet), denied)
  await assert.rejects(assist(p, 'translate', { target: 'fr' }, signal, false, quiet), denied)
  await assert.rejects(assist(p, 'rough', { prompt }, signal, false, quiet), denied)
  await assert.rejects(
    assist({ ...p, transcript: undefined }, 'rough', { prompt, local: true }, signal, true, quiet),
    /本地 Whisper/,
  )
  await assert.rejects(assist(p, 'rough', { prompt, local: 'true' }, signal, true, quiet), /布尔值/)
  await assert.rejects(assist(p, 'plan', { prompt, at: 4.1 }, signal, true, quiet), /秒数/)
  await assert.rejects(assist(p, 'plan', { prompt, includeText: 'yes' }, signal, true, quiet), /布尔值/)
  await assert.rejects(assist(p, 'translate', { target: 'constructor' }, signal, true, quiet), /目标语言/)
  await assert.rejects(assist(p, 'transcribe', { language: 'xx' }, signal, true, quiet), /转录语言/)
  await assert.rejects(assist(p, 'silence', { language: 'zh' }, signal, true, quiet), /不支持字段/)
  await assert.rejects(assist(p, 'plan', { prompt }, AbortSignal.abort(), true, quiet), {
    name: 'AbortError',
  })
  p.trackLocks = ['caption']
  await assert.rejects(assist(p, 'translate', { target: 'ja' }, signal, true, quiet), /字幕轨已锁定/)
  await assert.rejects(assist(p, 'transcribe', {}, signal, true, quiet), /字幕轨已锁定/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('CLI model plan maps the edited playhead, limits text sharing and keeps old pending operations on hold', async (t) => {
  const sent: string[] = []
  services(t, (init) => {
    sent.push(JSON.parse(String(init.body)).messages[1].content)
    return answer({ operations: [{ kind: 'volume', start: 0, end: 1, value: 0.5 }] })
  })
  const p = source()
  p.operations = [
    { kind: 'cut', id: 'old', start: 0, end: 1, status: 'applied' },
    { kind: 'split', id: 'future', start: 1.5, end: 1.5, status: 'pending' },
  ]
  const original = structuredClone(p)
  const next = await assist(p, 'plan', { prompt: '降低开头声音', at: 0.5 }, signal, true, quiet)
  const data = JSON.parse(sent[0])
  assert.equal(data.playhead, 0.5)
  assert.equal(data.duration, 3)
  assert.equal(data.transcript, undefined)
  assert(!sent[0].includes('private.mov'))
  assert(!sent[0].includes('secret-file'))
  assert.deepEqual(
    next.operations.map((o) => [o.kind, o.start, o.end, o.status]),
    [
      ['cut', 0, 1, 'applied'],
      ['volume', 1, 2, 'applied'],
      ['split', 1.5, 1.5, 'pending'],
    ],
  )
  await assist(p, 'plan', { prompt: '开头声音', includeText: true }, signal, true, quiet)
  assert.deepEqual(
    JSON.parse(sent[1]).transcript.map((v: { text: string }) => v.text),
    ['点击演示', '谢谢'],
  )
  await assert.rejects(
    assist({ ...p, trackLocks: ['sound'] }, 'plan', { prompt: '降低声音' }, signal, true, quiet),
    /原声轨已锁定/,
  )
  assert.deepEqual(p, original)
})

test('CLI rejects cancelled model requests, out-of-scope selections and invalid model edits without mutating the original', async (t) => {
  const ctrl = new AbortController()
  const replies = [{ ids: [1, 2] }, { operations: [{ kind: 'cut', start: 0, end: 4 }] }]
  services(t, () => {
    if (replies.length) return answer(replies.shift())
    ctrl.abort()
    return answer({ operations: [{ kind: 'volume', value: 0.3, start: 0, end: 1 }] })
  })
  const p = source()
  const original = structuredClone(p)
  await assert.rejects(assist(p, 'rough', { prompt }, signal, true, quiet), /超出了时长/)
  await assert.rejects(assist(p, 'plan', { prompt }, signal, true, quiet), /全部|保留/)
  await assert.rejects(assist(p, 'plan', { prompt }, ctrl.signal, true, quiet), { name: 'AbortError' })
  assert.deepEqual(p, original)
})

test('CLI rough cut uses local rules on request, otherwise a configured model, with aligned captions and protected tracks', async (t) => {
  const fetch = services(t, () => answer({ ids: [0] }))
  const p = source()
  const local = await assist(p, 'rough', { prompt, local: true }, signal, false, quiet)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(checkProject(local).duration, 2)
  assert.deepEqual(
    checkProject(local).captions.map((c) => c.text),
    ['点击演示'],
  )
  const model = await assist(p, 'rough', { prompt }, signal, true, quiet)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(checkProject(model).duration, 1)
  assert.deepEqual(
    checkProject(model).captions.map((c) => c.text),
    ['您好'],
  )
  assert(model.operations.every((o) => o.status === 'applied'))
  await assert.rejects(
    assist({ ...p, trackLocks: ['video'] }, 'rough', { prompt, local: true }, signal, false, quiet),
    /视频轨已锁定/,
  )
  assert.deepEqual(source(), p)
})

test('CLI translation only sends missing visible lines, preserves manual translations and reuses saved editions offline', async (t) => {
  const sent: string[] = []
  const fetch = services(t, (init) => {
    sent.push(JSON.parse(String(init.body)).messages[1].content)
    return answer({ translations: [{ index: 0, text: 'Démonstration' }] })
  })
  const p = source()
  p.transcript![0].translations = { fr: 'Bonjour', es: 'Hola' }
  p.operations = captionOps(p.transcript!)
  p.operations[2].status = 'disabled'
  const original = structuredClone(p)
  const next = await assist(p, 'translate', { target: 'fr' }, signal, true, quiet)
  assert.deepEqual(JSON.parse(sent[0]), { target: 'fr', lines: ['点击演示'] })
  assert.deepEqual(next.transcript![0].translations, { fr: 'Bonjour', es: 'Hola' })
  assert.deepEqual(
    checkProject(next).captions.map((c) => c.text),
    ['您好\nBonjour', '点击演示\nDémonstration'],
  )
  const selected = await assist(
    next,
    'translate',
    { target: 'fr', layout: 'translation' },
    signal,
    false,
    quiet,
  )
  assert.deepEqual(
    checkProject(selected).captions.map((c) => c.text),
    ['Bonjour', 'Démonstration'],
  )
  assert.equal(fetch.mock.callCount(), 1)
  assert.deepEqual(p, original)
})

test('CLI transcribes actual extracted audio through a mock ASR, keeps manual titles and removes silence offline', async (t) => {
  const path = await mkdtemp(join(tmpdir(), 'cutflow-cli-voice-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  const file = join(path, '测试.mkv')
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=s=64x36:r=30:d=4',
    '-f',
    'lavfi',
    '-i',
    "sine=r=16000:d=4,volume=0:enable='between(t,1,2.5)'",
    '-c:a',
    'pcm_s16le',
    '-c:v',
    'mpeg4',
    file,
  ])
  const asset = await probe(file)
  const p: Project = {
    ...blank(),
    assets: [asset],
    sequence: [asset.id],
    operations: [{ kind: 'caption', id: 'manual', start: 3, end: 4, text: '手工', status: 'applied' }],
  }
  const requests: FormData[] = []
  const fetch = services(t, (init) => {
    requests.push(init.body as FormData)
    return Response.json({ segments: [{ start: 0, end: 1, text: 'Hello' }] })
  })
  const transcript = await assist(p, 'transcribe', { language: 'en' }, signal, true, quiet)
  assert.equal(requests[0].get('language'), 'en')
  assert.equal(transcript.transcript![0].text, 'Hello')
  assert.deepEqual(
    checkProject(transcript)
      .captions.map((c) => c.text)
      .sort(),
    ['Hello', '手工'],
  )
  const edited = await assist(transcript, 'silence', {}, signal, false, quiet)
  const cut = edited.operations.find((op) => op.kind === 'cut')!
  assert(cut.start > 1 && cut.end < 2.5 && cut.end - cut.start > 1)
  assert.equal(cut.status, 'applied')
  const again = await assist(edited, 'silence', {}, signal, false, quiet)
  assert.deepEqual(again, edited)
  assert.equal(fetch.mock.callCount(), 1)
})
