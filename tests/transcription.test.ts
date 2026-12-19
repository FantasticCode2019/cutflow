import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank } from '../src/core/document'
import type { Asset } from '../src/core/types'
import { binary, probe } from '../src/desktop/media'
import { transcribeTimeline } from '../src/desktop/transcription'

async function fixture(t: TestContext, seconds = 2, silent = false) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 转录-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const key of ['WHISPER_BIN', 'WHISPER_MODEL', 'ASR_URL', 'ASR_KEY', 'ASR_MODEL']) {
    const name = 'CUTFLOW_' + key
    const value = process.env[name]
    delete process.env[name]
    t.after(() => {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    })
  }
  const file = join(dir, 'private-filename.mkv')
  execFileSync(binary('ffmpeg'), [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=s=32x32:r=1:d=' + seconds,
    '-f',
    'lavfi',
    '-i',
    (silent ? 'anullsrc=r=24000' : 'sine=r=24000') + ':d=' + seconds,
    '-ac',
    '2',
    '-c:a',
    'pcm_s16le',
    '-c:v',
    'mpeg4',
    '-metadata',
    'title=private-title',
    file,
  ])
  const asset = await probe(file)
  const project = { ...blank(), assets: [asset], sequence: [asset.id] }
  return { dir, asset, project }
}

const quiet = () => {}
const signal = () => AbortSignal.timeout(30_000)
const service = 'https://speech.invalid/v1'

test('ASR recognizes a repeated asset once, skips silent tracks and retains unedited sequence anchors', async (t) => {
  const { asset, project } = await fixture(t)
  const silent: Asset = { ...asset, id: 'silent', duration: 5, hasAudio: false }
  project.assets.push(silent)
  project.sequence.push(silent.id, asset.id)
  project.operations.push({ kind: 'cut', id: 'removed', start: 0, end: 1, status: 'applied' })
  const progress: string[] = []
  process.env.CUTFLOW_ASR_URL = service
  const requests: FormData[] = []
  t.mock.method(globalThis, 'fetch', (_: URL, init: RequestInit) => {
    requests.push(init.body as FormData)
    return Response.json({
      segments: [
        { start: 1, end: 3, text: ' B ' },
        { start: 0, end: 0.5, text: 'A' },
        { start: 0.5, end: 1, text: '[BLANK_AUDIO]' },
        { start: 4, end: 5, text: 'out of range' },
      ],
    })
  })
  const cues = await transcribeTimeline(project, 'auto', signal(), (message) => progress.push(message))
  assert.deepEqual(
    cues.map(({ start, end, text }) => [start, end, text]),
    [
      [0, 0.5, 'A'],
      [1, 2, 'B'],
      [7, 7.5, 'A'],
      [8, 9, 'B'],
    ],
  )
  assert.equal(new Set(cues.map((c) => c.id)).size, 4)
  assert.equal(requests.length, 1)
  assert.ok(progress.some((s) => s.includes('1 / 1')))
  const form = requests[0]
  assert.equal(form.get('language'), null)
  assert.equal(form.get('response_format'), 'verbose_json')
  assert.equal(form.get('timestamp_granularities[]'), 'segment')
  assert.equal(form.get('model'), 'whisper-1')
  const file = form.get('file')
  assert.ok(file instanceof File)
  assert.equal(file.name, 'audio.wav')
  const wav = Buffer.from(await file.arrayBuffer())
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 16_000)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.ok(!wav.includes('private-'))
})

test('long recordings are extracted in bounded chunks with timestamps relative to each chunk', async (t) => {
  const { project } = await fixture(t, 301)
  process.env.CUTFLOW_ASR_URL = service
  process.env.CUTFLOW_ASR_MODEL = 'custom-model'
  const requests: FormData[] = []
  t.mock.method(globalThis, 'fetch', (_: URL, init: RequestInit) => {
    requests.push(init.body as FormData)
    return Response.json({ segments: [{ start: 0.25, end: 2, text: '你好' }] })
  })
  const cues = await transcribeTimeline(project, 'zh', signal(), quiet)
  assert.deepEqual(
    cues.map(({ start, end }) => [start, end]),
    [
      [0.25, 2],
      [300.25, 301],
    ],
  )
  assert.equal(requests.length, 2)
  for (const form of requests) {
    assert.equal(form.get('model'), 'custom-model')
    assert.equal(form.get('language'), 'zh')
  }
  assert.ok(Math.abs((requests[0].get('file') as File).size - 300 * 32_000) < 100)
  assert.ok(Math.abs((requests[1].get('file') as File).size - 32_000) < 100)
})

test('missing configuration, missing audio and silent audio produce helpful errors without uploads', async (t) => {
  const { project, asset } = await fixture(t, 2, true)
  const requests = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected request')
  })
  await assert.rejects(transcribeTimeline(project, 'zh', signal(), quiet), /配置/)
  process.env.CUTFLOW_ASR_URL = service
  await assert.rejects(transcribeTimeline(project, 'en', signal(), quiet), /没有识别到语音/)
  asset.hasAudio = false
  await assert.rejects(transcribeTimeline(project, 'en', signal(), quiet), /没有音轨/)
  await assert.rejects(transcribeTimeline(blank(), 'en', signal(), quiet), /添加视频/)
  assert.equal(requests.mock.callCount(), 0)
})

test('a failing local recognizer never falls back to the configured service', async (t) => {
  const { project, dir } = await fixture(t)
  process.env.CUTFLOW_ASR_URL = service
  process.env.CUTFLOW_WHISPER_MODEL = 'mock-model.bin'
  process.env.CUTFLOW_WHISPER_BIN = join(dir, 'missing-cli')
  const requests = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected request')
  })
  await assert.rejects(transcribeTimeline(project, 'zh', signal(), quiet), /本地转录失败/)
  assert.equal(requests.mock.callCount(), 0)
})

test(
  'local CLI writes timestamped SRT and temporary audio is cleaned up',
  {
    skip: process.platform === 'win32' && 'fixture uses a POSIX shebang',
  },
  async (t) => {
    const { project, dir } = await fixture(t)
    const executable = join(dir, 'mock whisper')
    await writeFile(
      executable,
      `#!/usr/bin/env node
    const fs = require('node:fs')
    const arg = name => process.argv[process.argv.indexOf(name) + 1]
    if (arg('-l') !== 'en' || !process.argv.includes('-osrt') || !fs.existsSync(arg('-f'))) process.exit(1)
    fs.writeFileSync(arg('-of') + '.srt', '1\\n00:00:00,250 --> 00:00:01,100\\n' + arg('-f') + '\\n')
  `,
      { mode: 0o700 },
    )
    process.env.CUTFLOW_WHISPER_MODEL = 'mock-model.bin'
    process.env.CUTFLOW_WHISPER_BIN = executable
    const [cue] = await transcribeTimeline(project, 'en', signal(), quiet)
    assert.equal(cue.start, 0.25)
    assert.equal(cue.end, 1.1)
    assert.ok(cue.text.endsWith('audio.wav'))
    await assert.rejects(stat(cue.text), { code: 'ENOENT' })
  },
)

test(
  'local progress supports interrupting a running CLI and cleaning up its input',
  { skip: process.platform === 'win32' && 'fixture uses a POSIX shebang' },
  async (t) => {
    const { project, dir } = await fixture(t)
    const executable = join(dir, 'mock whisper')
    const marker = join(dir, 'input.txt')
    await writeFile(
      executable,
      `#!/usr/bin/env node
      require('node:fs').writeFileSync(${JSON.stringify(marker)}, process.argv[process.argv.indexOf('-f') + 1])
      process.stderr.write('whisper_print_progress_callback: progress =  25%')
      setTimeout(() => process.exit(1), 10000)
    `,
      { mode: 0o700 },
    )
    process.env.CUTFLOW_WHISPER_MODEL = 'mock-model.bin'
    process.env.CUTFLOW_WHISPER_BIN = executable
    const controller = new AbortController()
    await assert.rejects(
      transcribeTimeline(project, 'auto', controller.signal, (progress) => {
        if (progress.includes('25%')) controller.abort()
      }),
      { name: 'AbortError' },
    )
    const wav = await readFile(marker, 'utf8')
    await assert.rejects(stat(wav), { code: 'ENOENT' })
  },
)

test('invalid remote timestamps fail clearly and late results are discarded after cancellation', async (t) => {
  const { project } = await fixture(t)
  process.env.CUTFLOW_ASR_URL = service
  const abort = new AbortController()
  let request = 0
  t.mock.method(globalThis, 'fetch', () => {
    request++
    if (request === 1) return Response.json({ text: 'untimed' })
    if (request === 2) return Response.json({ segments: [{ start: '0', end: 1, text: 'bad start' }] })
    abort.abort()
    return Response.json({ segments: [{ start: 0, end: 1, text: 'late' }] })
  })
  await assert.rejects(transcribeTimeline(project, 'en', signal(), quiet), /时间戳/)
  await assert.rejects(transcribeTimeline(project, 'en', signal(), quiet), /片段时间/)
  await assert.rejects(transcribeTimeline(project, 'en', abort.signal, quiet), { name: 'AbortError' })
  await assert.rejects(transcribeTimeline(project, 'en', abort.signal, quiet), { name: 'AbortError' })
  assert.equal(request, 3)
})
