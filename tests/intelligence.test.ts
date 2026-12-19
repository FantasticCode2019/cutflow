import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { compile } from '../src/core/timeline'
import type { Asset, Project } from '../src/core/types'
import { capabilities, plan, previewSpeech, transcribe } from '../src/desktop/intelligence'
import { binary } from '../src/desktop/media'
import { record } from '../src/ui/recorder'

const video: Asset = {
  id: 'secret-id',
  path: '/private/movie.mp4',
  url: 'secret-url',
  name: 'movie.mp4',
  kind: 'video',
  duration: 10,
  width: 640,
  height: 360,
  fps: 24,
  hasAudio: true,
}
const project: Project = {
  version: 1,
  revision: 3,
  name: 'private-project',
  ratio: 'original',
  assets: [video, { ...video, id: 'sound-id', kind: 'audio' }],
  sequence: [video.id],
  operations: [
    { id: 'secret-op', kind: 'speed', start: 0, end: 4, value: 2, status: 'applied' },
    { id: 'cut', kind: 'cut', start: 4, end: 6, status: 'applied' },
  ],
}
const timeline = compile(project)
const controller = new AbortController()
const bytes = new Uint8Array([1, 2, 3])
const command = (signal = controller.signal) => plan('剪辑', project, timeline, 1, timeline.clips[0], signal)
const chat = (operations: unknown[]) =>
  Response.json({
    choices: [{ message: { content: JSON.stringify({ operations }) } }],
  })

const saved = new Map<string, string | undefined>()
beforeEach(() => {
  const keys = [
    'WHISPER_MODEL',
    'WHISPER_BIN',
    'LLM_MODEL',
    'LLM_URL',
    'LLM_KEY',
    'ASR_URL',
    'ASR_MODEL',
    'ASR_KEY',
  ]
  for (const key of keys) {
    const name = 'CUTFLOW_' + key
    saved.set(name, process.env[name])
    delete process.env[name]
  }
})
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

function configure() {
  process.env.CUTFLOW_LLM_URL = 'http://127.0.0.1:8080/v1/'
  process.env.CUTFLOW_LLM_KEY = 'private-token'
  process.env.CUTFLOW_LLM_MODEL = 'local-model'
  process.env.CUTFLOW_ASR_URL = 'https://speech.invalid/v1/audio/transcriptions'
}

test('model time ranges cannot overcut a transition, while a safe head trim still maps through speed', async (t) => {
  configure()
  const p: Project = {
    ...project,
    operations: [
      ...project.operations,
      {
        id: 'fade',
        kind: 'effect',
        effect: 'transition',
        params: { style: 'fade', duration: 0.4 },
        status: 'applied',
        start: 0,
        end: 10,
      },
    ],
  }
  const edited = compile(p)
  const request = () => plan('剪片', p, edited, 0, undefined, controller.signal)
  let span = { start: 1.75, end: 1.85 }
  t.mock.method(globalThis, 'fetch', async () => chat([{ kind: 'cut', ...span }]))
  await assert.rejects(request(), /交叠转场/)
  span = { start: 0, end: 0.65 }
  const [cut] = await request()
  assert.deepEqual([cut.start, cut.end, cut.status], [0, 1.3, 'pending'])
})

test('services are opt-in and a failed local recognizer never falls back to HTTP', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('unexpected network request')
  })
  assert.deepEqual(capabilities(), { asr: null, llm: null })
  await assert.rejects(command(), /配置/)
  await assert.rejects(transcribe(bytes, controller.signal), /配置/)
  configure()
  process.env.CUTFLOW_WHISPER_MODEL = 'missing-file.bin'
  assert.deepEqual(capabilities(), { asr: 'local', llm: 'local-model' })
  await assert.rejects(transcribe(bytes, controller.signal), /本地语音识别失败/)
  assert.equal(network.mock.callCount(), 0)
})

test(
  'local ASR converts WebM to 16kHz mono WAV, consumes the CLI transcript and erases temporary audio',
  { skip: process.platform === 'win32' && 'test CLI uses a POSIX shebang' },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'cutflow-whisper-test-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const executable = join(dir, 'mock whisper')
    await writeFile(
      executable,
      `#!/usr/bin/env node
      const fs = require('node:fs')
      const arg = name => process.argv[process.argv.indexOf(name) + 1]
      const wav = fs.readFileSync(arg('-f'))
      if (arg('-l') !== 'zh' || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16000) process.exit(1)
      fs.writeFileSync(arg('-of') + '.txt', arg('-f'))
    `,
      { mode: 0o700 },
    )
    process.env.CUTFLOW_WHISPER_BIN = executable
    process.env.CUTFLOW_WHISPER_MODEL = 'local model.bin'
    const webm = execFileSync(binary('ffmpeg'), [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=d=0.25',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      '-',
    ])
    const transcript = await transcribe(webm, controller.signal)
    assert.ok(transcript.endsWith('command.wav'))
    await assert.rejects(stat(transcript), { code: 'ENOENT' })
  },
)

test('drafts cannot contact a remote ASR, even with stale client capabilities', async (t) => {
  configure()
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Draft reached network'))
  await assert.rejects(previewSpeech(bytes, controller.signal), /仅支持本地/)
  await assert.rejects(previewSpeech(bytes, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(previewSpeech(new Uint8Array(), controller.signal), /未录到/)
  await assert.rejects(previewSpeech(new Uint8Array(8 * 1024 * 1024 + 1), controller.signal), /过长/)
  process.env.CUTFLOW_WHISPER_MODEL = 'missing-file.bin'
  await assert.rejects(previewSpeech(bytes, controller.signal), /本地语音识别失败/)
  const silence = execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=d=1',
    '-c:a',
    'libopus',
    '-f',
    'webm',
    '-',
  ])
  assert.equal(await previewSpeech(silence, controller.signal), '')
  await assert.rejects(transcribe(silence, controller.signal), /未识别到语音/)
  assert.equal(network.mock.callCount(), 0)
})

test('remote ASR posts only command audio to the configured endpoint', async (t) => {
  configure()
  assert.equal(capabilities().asr, 'remote')
  let sent: Request | undefined
  t.mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
    sent = new Request(url, init)
    return Response.json({ text: '  删除上一秒。 ' })
  })
  assert.equal(await transcribe(bytes, controller.signal), '删除上一秒。')
  assert.ok(sent)
  assert.equal(sent.url, process.env.CUTFLOW_ASR_URL)
  assert.equal(sent.redirect, 'error')
  assert.equal(sent.headers.get('authorization'), null)
  const form = await sent.formData()
  assert.equal(form.get('model'), 'whisper-1')
  assert.equal(form.get('language'), 'zh')
  const file = form.get('file')
  assert.ok(file instanceof Blob)
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes)
})

test('planning omits private metadata and maps output time through a speed change and a cut', async (t) => {
  configure()
  let sent: Request | undefined
  t.mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
    sent = new Request(url, init)
    return chat([
      { id: 'spoofed', status: 'applied', kind: 'caption', start: 1, end: 2, text: '字幕' },
      { kind: 'music', start: 2, end: 6, assetId: 'audio1', extra: 'unused' },
    ])
  })
  const result = await command()
  assert.ok(sent)
  assert.equal(sent.url, 'http://127.0.0.1:8080/v1/chat/completions')
  assert.equal(sent.headers.get('authorization'), 'Bearer private-token')
  const body = await sent.text()
  assert.doesNotMatch(body, /private|movie.mp4|secret|sound-id/)
  assert.equal(JSON.parse(JSON.parse(body).messages[1].content).playhead, 1)
  assert.notEqual(result[0].id, 'spoofed')
  assert.deepEqual(
    result.map(({ id, ...op }) => op),
    [
      { status: 'pending', kind: 'caption', start: 2, end: 4, prompt: '剪辑', text: '字幕' },
      {
        status: 'pending',
        kind: 'music',
        start: 6,
        end: 10,
        prompt: '剪辑',
        value: 0.25,
        assetId: 'sound-id',
      },
    ],
  )
})

test('model music choices omit detached recordings even after their operation is removed', async (t) => {
  configure()
  const p = structuredClone(project)
  p.assets.unshift({ ...p.assets[1], id: 'voice', recording: true, duration: 50 })
  let body = ''
  t.mock.method(globalThis, 'fetch', (_url: URL, init: RequestInit) => {
    body = String(init.body)
    return chat([{ kind: 'music', start: 0, end: 2, assetId: 'audio1' }])
  })
  const ops = await plan('配乐', p, timeline, 1, undefined, controller.signal)
  assert.equal(ops[0].assetId, 'sound-id')
  assert.deepEqual(JSON.parse(JSON.parse(body).messages[1].content).audio, [
    { assetId: 'audio1', duration: 10 },
  ])
})

test('motion, black fades and silent overlay use allowlisted fields and prefer off-sequence video', async (t) => {
  configure()
  const p = structuredClone(project)
  p.assets.push({ ...video, id: 'unused-private-id', path: '/private/broll.mov', duration: 3 })
  let body = ''
  t.mock.method(globalThis, 'fetch', (_url: URL, init: RequestInit) => {
    body = String(init.body)
    return chat([
      { kind: 'overlay', assetId: 'video1', start: 2, end: 5, value: 1, text: 'ignored' },
      { kind: 'motion', start: 0, end: 1, value: 1.25 },
      { kind: 'fade', start: 1.75, end: 2.25 },
    ])
  })
  const ops = await plan('转场', p, timeline, 1, undefined, controller.signal)
  assert.doesNotMatch(body, /private|broll.mov|movie.mp4|secret|sound-id/)
  assert.deepEqual(JSON.parse(JSON.parse(body).messages[1].content).video, [
    { assetId: 'video1', duration: 3, inSequence: false },
    { assetId: 'video2', duration: 10, inSequence: true },
  ])
  assert.deepEqual(
    ops.map(({ id, prompt, ...op }) => op),
    [
      { kind: 'overlay', assetId: 'unused-private-id', start: 6, end: 9, status: 'pending' },
      { kind: 'motion', start: 0, end: 2, value: 1.25, status: 'pending' },
      { kind: 'fade', start: 3.5, end: 6.25, status: 'pending' },
    ],
  )
})

test('transcript sharing is opt-in, excludes cut speech and uses edited times', async (t) => {
  configure()
  const p = structuredClone(project)
  p.operations.push({ id: 'split', kind: 'split', start: 2, end: 2, status: 'applied' })
  p.transcript = [
    { id: 'secret-id-1', text: '结尾', start: 6, end: 9 },
    { id: 'secret-id-2', text: '已删除', start: 4, end: 6 },
    { id: 'secret-id-3', text: '部分删除', start: 3, end: 5 },
    { id: 'secret-id-4', text: '跨越删除区域', start: 3, end: 7 },
    { id: 'secret-id-5', text: '开场', start: 1, end: 4 },
  ]
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', (_url: URL, init: RequestInit) => {
    sent.push(String(init.body))
    return chat([{ kind: 'cut', start: 0, end: 0.5 }])
  })
  const edited = compile(p)
  await plan('精华', p, edited, 1, undefined, controller.signal)
  await plan('精华', p, edited, 1, undefined, controller.signal, true)
  assert.doesNotMatch(sent[0], /开场|结尾|删除区域|已删除|部分删除/)
  assert.equal(JSON.parse(JSON.parse(sent[0]).messages[1].content).transcript, undefined)
  assert.doesNotMatch(sent[1], /private|movie.mp4|secret|已删除|部分删除|跨越删除区域/)
  assert.deepEqual(JSON.parse(JSON.parse(sent[1]).messages[1].content).transcript, [
    { start: 0.5, end: 2, text: '开场' },
    { start: 2, end: 5, text: '结尾' },
  ])
})

test('overlay cannot outlast its source after a planned speed change', async (t) => {
  configure()
  const p = structuredClone(project)
  p.assets.push({ ...video, id: 'short-video', duration: 1 })
  t.mock.method(globalThis, 'fetch', () =>
    chat([
      { kind: 'overlay', start: 2, end: 3, assetId: 'video1' },
      { kind: 'speed', start: 2, end: 3, value: 0.5 },
    ]),
  )
  await assert.rejects(plan('叠加和慢放', p, timeline, 2, undefined, controller.signal), /时长|过长|超出/)
})

test('long transcripts are sampled across the whole edit and clipped at Unicode boundaries', async (t) => {
  configure()
  const p = structuredClone(project)
  p.operations = []
  p.transcript = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i),
    start: i / 100,
    end: (i + 1) / 100,
    text: '🎙'.repeat(500),
  }))
  let body = ''
  t.mock.method(globalThis, 'fetch', (_url: URL, init: RequestInit) => {
    body = String(init.body)
    return chat([{ kind: 'split', start: 1 }])
  })
  await plan('精华', p, compile(p), 1, undefined, controller.signal, true)
  const snippets = JSON.parse(JSON.parse(body).messages[1].content).transcript
  assert.equal(snippets.length, 80)
  assert.equal(snippets[0].text, '🎙'.repeat(79) + '…')
  assert.equal(snippets[0].start, 0)
  assert.equal(snippets.at(-1).end, 10)
})

test('invalid plans and all-footage cuts fail atomically', async (t) => {
  configure()
  const responses = [
    chat([{ kind: 'shell', start: 0, end: 1 }]),
    chat([{ kind: 'cut', start: 0, end: 7 }]),
    chat([{ kind: 'speed', start: 0, end: 1, value: 0 }]),
    chat([{ kind: 'music', start: 0, end: 1, assetId: 'sound-id' }]),
    chat([{ kind: 'overlay', start: 0, end: 1, assetId: 'secret-id' }]),
    chat([{ kind: 'overlay', start: 0, end: 1, assetId: 'audio1' }]),
    chat([{ kind: 'motion', start: 0, end: 1, value: 1.51 }]),
    chat([{ kind: 'motion', start: 0, end: 1, value: 0.99 }]),
    chat([{ kind: 'fade', start: 1, end: 1 }]),
    chat([
      { kind: 'cut', start: 0, end: 2 },
      { kind: 'cut', start: 2, end: 6 },
    ]),
    chat([]),
  ]
  t.mock.method(globalThis, 'fetch', () => responses.shift())
  while (responses.length) await assert.rejects(command(), /无效|倍速|全部|未生成/)
  assert.equal(project.operations.length, 2)
})

test('network errors redact provider response bodies and canceled planning drops late results', async (t) => {
  configure()
  const abort = new AbortController()
  t.mock.method(globalThis, 'fetch', (url: URL) => {
    if (url.hostname === 'speech.invalid') return new Response('private-token', { status: 401 })
    abort.abort()
    return chat([{ kind: 'split', start: 1 }])
  })
  await assert.rejects(
    transcribe(bytes, controller.signal),
    (error) =>
      error instanceof Error && error.message.includes('401') && !error.message.includes('private-token'),
  )
  await assert.rejects(command(abort.signal), { name: 'AbortError' })
  process.env.CUTFLOW_ASR_URL = 'http://plain.invalid/v1'
  await assert.rejects(transcribe(bytes, controller.signal), /HTTPS/)
})

test('microphone is released on setup failure, normal stop and cancellation', async (t) => {
  let released = false
  class Recorder {
    state = 'inactive'
    ondataavailable?: (event: { data: Blob }) => void
    onstop?: () => void
    start() {
      this.state = 'recording'
    }
    stop() {
      this.state = 'inactive'
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob([bytes]) })
        this.onstop?.()
      })
    }
  }
  for (const key of ['navigator', 'MediaRecorder']) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const stream = {
    getTracks: () => [
      {
        stop() {
          released = true
        },
      },
    ],
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => stream } },
  })
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: undefined })
  await assert.rejects(record(), /启动录音/)
  assert.ok(released)
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: Recorder })
  released = false
  assert.deepEqual(await (await record()).stop(), bytes)
  assert.ok(released)
  released = false
  const recording = await record()
  recording.cancel()
  await assert.rejects(recording.stop(), { name: 'AbortError' })
  assert.ok(released)
})

test('speech previews coalesce slow work, retain the WebM header and drop late results', async (t) => {
  let elapsed = 0
  t.mock.method(performance, 'now', () => elapsed)
  const stopped = t.mock.fn()
  const cancel = t.mock.fn()
  let emit: (n: number) => void
  class Recorder {
    state = 'recording'
    ondataavailable!: (event: { data: Blob }) => void
    onstop!: () => void
    start(slice: number) {
      assert.ok(slice > 0)
      emit = (n) => this.ondataavailable({ data: new Blob([Uint8Array.of(n)]) })
    }
    stop() {
      this.state = 'inactive'
      queueMicrotask(() => {
        emit(6)
        this.onstop()
      })
    }
  }
  for (const [key, value] of Object.entries({
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopped }] }) } },
    MediaRecorder: Recorder,
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const drafts: string[] = []
  const requests: number[][] = []
  let resolve: (text: string) => void
  const mic = await record({
    recognize: async (data) => {
      requests.push([...data])
      if (requests.length === 1) throw Error('incomplete packet')
      return new Promise<string>((done) => {
        resolve = done
      })
    },
    update: (text) => drafts.push(text),
    cancel,
  })
  const tick = async (n: number, time: number) => {
    elapsed = time
    emit(n)
    await new Promise((done) => setImmediate(done))
  }
  await tick(1, 300)
  await tick(2, 1300)
  await tick(3, 2800)
  await tick(4, 5000)
  assert.deepEqual(requests, [
    [1, 2],
    [1, 2, 3],
  ])
  resolve!('请帮我')
  await new Promise((done) => setImmediate(done))
  await tick(5, 6000)
  assert.deepEqual(requests.at(-1), [1, 2, 3, 4, 5])
  const final = mic.stop()
  resolve!('迟到的草稿')
  assert.deepEqual([...(await final)], [1, 2, 3, 4, 5, 6])
  assert.deepEqual(drafts, ['请帮我'])
  assert.equal(cancel.mock.callCount(), 1)
  assert.equal(stopped.mock.callCount(), 1)
})

test('model effects are resolved against the local registry and reject unsafe or ineffective plans', async (t) => {
  configure()
  let action: Record<string, unknown> = { effect: 'mosaic', params: { width: 60 } }
  t.mock.method(globalThis, 'fetch', () => chat([{ kind: 'effect', start: 0, end: 1, ...action }]))
  const request = () => plan('加马赛克', project, timeline, 0, undefined, controller.signal)
  const [edit] = await request()
  assert.equal(edit.params?.width, 60)
  assert.equal(edit.params?.height, 25)
  for (const bad of [
    { effect: 'mosaic', params: { x: '1;movie' } },
    { effect: 'constructor' },
    { effect: 'transition', params: { style: 'unsafe' } },
    { effect: 'lut' },
    { effect: 'key', assetId: 'missing' },
    { effect: 'duck' },
  ]) {
    action = bad
    await assert.rejects(request)
  }
})

test('conversation context is opt-in, bounded and independent of transcript sharing', async (t) => {
  configure()
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', (_url: URL, init: RequestInit) => {
    sent.push(String(init.body))
    return chat([{ kind: 'caption', start: 0, end: 1, text: 'ok' }])
  })
  const p: Project = {
    ...project,
    assistant: {
      turns: [{ id: 'private-id', prompt: 'private-command', reply: 'private-reply', ids: ['secret-op'] }],
    },
  }
  const call = (history?: string[]) =>
    plan('处理', p, timeline, 1, undefined, controller.signal, false, history)
  await call()
  await call(['第一条指令', '第二条指令'])
  assert.doesNotMatch(sent.join(''), /private-|secret-op|movie.mp4/)
  const contexts = sent.map((body) => JSON.parse(JSON.parse(body).messages[1].content))
  assert.equal(contexts[0].previousPrompts, undefined)
  assert.deepEqual(contexts[1].previousPrompts, ['第一条指令', '第二条指令'])
  assert.equal(contexts[1].transcript, undefined)
  await assert.rejects(call(['a', 'b', 'c', 'd']), /历史指令/)
  await assert.rejects(call(['a'.repeat(501)]), /历史指令/)
  assert.equal(sent.length, 2)
})
