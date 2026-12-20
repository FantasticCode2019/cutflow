import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank } from '../src/core/document'
import type { Asset } from '../src/core/types'
import { audioSpans } from '../src/desktop/audioSpans'
import { binary, probe } from '../src/desktop/media'
import { analyzeSilence } from '../src/desktop/silence'
import { TranscriptChunks, transcribeTimeline } from '../src/desktop/transcription'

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
const approveMockAsr = (detail: string) => detail.includes('https://speech.invalid ')

test('full ASR recognizes a repeated asset once, skips silent tracks and retains unedited sequence anchors', async (t) => {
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
        { start: 1, end: 3, text: ' B ', speaker: ' 嘉宾 ' },
        { start: 0, end: 0.5, text: 'A', speaker: 0 },
        { start: 0.5, end: 1, text: '[BLANK_AUDIO]' },
        { start: 4, end: 5, text: 'out of range' },
      ],
    })
  })
  const cues = await transcribeTimeline(
    project,
    'auto',
    signal(),
    (message) => progress.push(message),
    undefined,
    { scope: 'full' },
    approveMockAsr,
  )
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
  assert.deepEqual(
    cues.map((c) => c.speaker),
    ['0', '嘉宾', '0', '嘉宾'],
  )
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

test('full ASR projects reordered and repeated ranges without splitting words at a continuous seam', async (t) => {
  const { asset, project } = await fixture(t, 4)
  const insert = { ...asset, id: 'insert', hasAudio: false }
  project.assets.push(insert)
  project.sequence = [asset.id, asset.id, insert.id, asset.id, asset.id]
  project.ranges = [
    { in: 1, out: 2 },
    { in: 2, out: 3.5 },
    { in: 1, out: 2 },
    { in: 0, out: 0.75 },
    { in: 1.5, out: 2.5 },
  ]
  process.env.CUTFLOW_ASR_URL = service
  const calls = t.mock.method(globalThis, 'fetch', () =>
    Response.json({
      segments: [
        { start: 0.25, end: 1.5, text: 'A', speaker: { invalid: true } },
        { start: 1.5, end: 2.5, text: 'B' },
        { start: 3, end: 4, text: 'C' },
        { start: 3.5, end: 4, text: 'outside' },
      ],
    }),
  )
  const cues = await transcribeTimeline(
    project,
    'en',
    signal(),
    quiet,
    undefined,
    { scope: 'full' },
    approveMockAsr,
  )
  assert.equal(calls.mock.callCount(), 1)
  assert.equal(new Set(cues.map((c) => c.id)).size, 5)
  assert.ok(cues.every((c) => c.speaker === undefined))
  assert.deepEqual(
    cues.map(({ start, end, text }) => [start, end, text]),
    [
      [0, 0.5, 'A'],
      [0.5, 1.5, 'B'],
      [2, 2.5, 'C'],
      [3.75, 4.25, 'A'],
      [4.25, 5.25, 'B'],
    ],
  )
})

test('silence scans a split and repeated asset once and projects the actual FFmpeg gaps in batch order', async (t) => {
  const { asset, project } = await fixture(t, 4, true)
  const insert = { ...asset, id: 'insert', hasAudio: false }
  project.assets.push(insert)
  project.sequence = [asset.id, asset.id, insert.id, asset.id, asset.id]
  project.ranges = [
    { in: 0.5, out: 1.5 },
    { in: 1.5, out: 2.5 },
    { in: 1, out: 2 },
    { in: 3.25, out: 4 },
    { in: 0, out: 0.75 },
  ]
  assert.deepEqual([...audioSpans(project).assets], [asset])
  const edits = await analyzeSilence(project, signal())
  assert.deepEqual(
    edits.map(({ start, end }) => [Math.round(start * 1000), Math.round(end * 1000)]),
    [
      [0, 2000],
      [3000, 3650],
      [3850, 4500],
    ],
  )
  assert.equal(new Set(edits.map((op) => op.id)).size, 3)
  assert.ok(edits[0].batchId)
  assert.ok(
    edits.every(
      (op) =>
        op.batchId === edits[0].batchId &&
        op.kind === 'cut' &&
        op.status === 'pending' &&
        op.prompt === '删除静音',
    ),
  )
  const [full] = await analyzeSilence({ ...project, sequence: [asset.id], ranges: undefined }, signal())
  assert.notEqual(full.batchId, edits[0].batchId)
  assert.deepEqual([full.start, full.end], [0.1, 3.9])
  assert.deepEqual(
    await analyzeSilence({ ...project, sequence: [insert.id], ranges: undefined }, signal()),
    [],
  )
  await assert.rejects(analyzeSilence(project, AbortSignal.abort()), { name: 'AbortError' })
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
  const cues = await transcribeTimeline(project, 'zh', signal(), quiet, undefined, undefined, approveMockAsr)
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
  await assert.rejects(
    transcribeTimeline(project, 'en', signal(), quiet, undefined, undefined, approveMockAsr),
    /没有识别到语音/,
  )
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

test('translation refuses remote ASR, including when local translation fails or is cancelled', async (t) => {
  const { project, dir } = await fixture(t)
  process.env.CUTFLOW_ASR_URL = service
  const requests = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upload'))
  await assert.rejects(transcribeTimeline(project, 'translate-en', signal(), quiet), /多语言模型/)
  process.env.CUTFLOW_WHISPER_MODEL = join(dir, 'model.bin')
  process.env.CUTFLOW_WHISPER_BIN = join(dir, 'missing-cli')
  await assert.rejects(transcribeTimeline(project, 'translate-en', signal(), quiet), /原声译英失败/)
  await assert.rejects(transcribeTimeline(project, 'translate-en', AbortSignal.abort(), quiet), {
    name: 'AbortError',
  })
  assert.equal(requests.mock.callCount(), 0)
})

test(
  'speech translation detects the source language, splits English words and isolates both caches',
  { skip: process.platform === 'win32' && 'fixture uses a POSIX shebang' },
  async (t) => {
    const { project, dir } = await fixture(t)
    const executable = join(dir, 'mock whisper')
    const model = join(dir, 'model.bin')
    const log = join(dir, 'calls.txt')
    await writeFile(model, 'model')
    await writeFile(
      executable,
      `#!/usr/bin/env node
      const fs = require('node:fs')
      const arg = name => process.argv[process.argv.indexOf(name) + 1]
      const tr = process.argv.includes('-tr')
      if (tr && (arg('-l') !== 'auto' || arg('-ml') !== '42' || !process.argv.includes('-sow'))) process.exit(1)
      const text = tr ? 'Translation' : arg('-l')
      fs.appendFileSync(${JSON.stringify(log)},text + ' ')
      fs.writeFileSync(arg('-of') + '.srt', '1\\n00:00:00,250 --> 00:00:01,100\\n' + text + '\\n')
      process.stderr.write('progress = 50%')
    `,
      { mode: 0o700 },
    )
    process.env.CUTFLOW_WHISPER_MODEL = model
    process.env.CUTFLOW_WHISPER_BIN = executable
    process.env.CUTFLOW_ASR_URL = service
    const requests = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upload'))
    for (const cache of [undefined, join(dir, 'cache')]) {
      const progress: string[] = []
      const call = async (mode: 'auto' | 'en' | 'translate-en') => {
        const [cue] = await transcribeTimeline(project, mode, signal(), (s) => progress.push(s), cache)
        assert.deepEqual([cue.start, cue.end], [0.25, 1.1])
        return cue.text
      }
      assert.equal(await call('auto'), 'auto')
      assert.equal(await call('en'), 'en')
      assert.equal(await call('translate-en'), 'Translation')
      assert.ok(progress.includes('原声译英 · 1 / 1 · 50%'))
      assert.equal(await call('translate-en'), 'Translation')
      assert.match(progress.at(-1)!, /复用.*译英/)
      assert.equal(await call('auto'), 'auto')
      assert.equal(await call('en'), 'en')
    }
    assert.equal(await readFile(log, 'utf8'), 'auto en Translation auto en Translation ')
    assert.equal(requests.mock.callCount(), 0)
  },
)

test(
  'an English-only model cannot silently substitute transcription for speech translation',
  { skip: process.platform === 'win32' && 'fixture uses a POSIX shebang' },
  async (t) => {
    const { project, dir } = await fixture(t)
    const executable = join(dir, 'mock whisper')
    await writeFile(
      executable,
      `#!/usr/bin/env node
      const out = process.argv[process.argv.indexOf('-of') + 1] + '.srt'
      require('node:fs').writeFileSync(out, '1\\n00:00:00,250 --> 00:00:01,100\\nNot translated\\n')
      process.stderr.write('WARNING: model is not multilingual, ignoring language and translation options')
    `,
      { mode: 0o700 },
    )
    process.env.CUTFLOW_WHISPER_MODEL = 'mock-model.en.bin'
    process.env.CUTFLOW_WHISPER_BIN = executable
    await assert.rejects(transcribeTimeline(project, 'translate-en', signal(), quiet), /多语言模型/)
  },
)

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
  const recognize = (s: AbortSignal) =>
    transcribeTimeline(project, 'en', s, quiet, undefined, undefined, approveMockAsr)
  await assert.rejects(recognize(signal()), /时间戳/)
  await assert.rejects(recognize(signal()), /片段时间/)
  await assert.rejects(recognize(abort.signal), { name: 'AbortError' })
  await assert.rejects(recognize(abort.signal), { name: 'AbortError' })
  assert.equal(request, 3)
})

test('the local transcript LRU bounds both entry count and retained text, including empty chunks', () => {
  const cache = new TranscriptChunks(2)
  cache.set('a', [])
  cache.set('b', [])
  assert.deepEqual(cache.get('a'), [])
  cache.set('c', [])
  assert.equal(cache.get('b'), undefined)
  const small = new TranscriptChunks(10, 8)
  small.set('aa', [])
  small.set('bb', [])
  small.set('bb', [])
  assert.deepEqual(small.get('aa'), [])
  small.set('cc', [])
  assert.equal(small.get('bb'), undefined)
  small.set('too long', [])
  assert.equal(small.get('too long'), undefined)
  assert.deepEqual(small.get('cc'), [])
})

test('even silent local chunks are isolated by language, model, file, asset ID and exact interval', async (t) => {
  const { project, asset, dir } = await fixture(t, 2, true)
  const model = join(dir, 'model.bin')
  await writeFile(model, 'a')
  process.env.CUTFLOW_WHISPER_MODEL = model
  process.env.CUTFLOW_ASR_URL = service
  t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upload'))
  async function hit(language: 'zh' | 'en' = 'zh') {
    const progress: string[] = []
    await assert.rejects(
      transcribeTimeline(project, language, signal(), (s) => progress.push(s)),
      /没有识别到语音/,
    )
    assert.equal(progress.length, 1)
    return progress[0].startsWith('复用本地转录')
  }
  assert.equal(await hit(), false)
  assert.equal(await hit(), true)
  assert.equal(await hit('en'), false)
  assert.equal(await hit(), true)
  await writeFile(model, 'modified')
  assert.equal(await hit(), false)
  const other = join(dir, 'other.bin')
  await copyFile(model, other)
  process.env.CUTFLOW_WHISPER_MODEL = other
  assert.equal(await hit(), false)
  const copy = join(dir, 'other.mkv')
  await copyFile(asset.path, copy)
  asset.path = copy
  assert.equal(await hit(), false)
  await utimes(copy, 1_700_000_000, 1_700_000_000)
  assert.equal(await hit(), false)
  asset.id = 'new-session-id'
  project.sequence = [asset.id]
  assert.equal(await hit(), false)
  asset.duration = 1.7
  assert.equal(await hit(), false)
  assert.equal(await hit(), true)
})

test(
  'retry skips completed local chunks but transcribes the interrupted chunk again',
  {
    skip: process.platform === 'win32' && 'fixture uses a POSIX shebang',
  },
  async (t) => {
    const { project, asset, dir } = await fixture(t, 301)
    const executable = join(dir, 'mock whisper')
    const log = join(dir, 'calls.txt')
    await writeFile(
      executable,
      `#!/usr/bin/env node
    const fs=require('node:fs')
    const log=${JSON.stringify(log)}
    fs.appendFileSync(log,'x')
    const n=fs.statSync(log).size
    const out=process.argv[process.argv.indexOf('-of')+1]+'.srt'
    fs.writeFileSync(out,'1\\n00:00:00,250 --> 00:00:01,500\\nlocal '+n+'\\n')
    if(n===2){
      process.stderr.write('progress = 25%')
      setTimeout(()=>process.exit(1),10000)
    }
  `,
      { mode: 0o700 },
    )
    process.env.CUTFLOW_WHISPER_MODEL = join(dir, 'model.bin')
    await writeFile(process.env.CUTFLOW_WHISPER_MODEL, 'model')
    process.env.CUTFLOW_WHISPER_BIN = executable
    process.env.CUTFLOW_ASR_URL = service
    const uploads = t.mock.method(globalThis, 'fetch', () =>
      Response.json({ segments: [{ start: 0, end: 0.5, text: 'remote' }] }),
    )
    const abort = new AbortController()
    await assert.rejects(
      transcribeTimeline(project, 'en', abort.signal, (msg) => {
        if (msg.includes('2 / 2 · 25%')) abort.abort()
      }),
      { name: 'AbortError' },
    )
    assert.equal((await stat(log)).size, 2)
    const progress: string[] = []
    const cues = await transcribeTimeline(project, 'en', signal(), (s) => progress.push(s))
    assert.deepEqual(progress, ['复用本地转录 · 1 / 2', '正在提取音轨 · 2 / 2', '本地转录 · 2 / 2'])
    assert.deepEqual(
      cues.map(({ start, end, text }) => [start, end, text]),
      [
        [0.25, 1.5, 'local 1'],
        [300.25, 301, 'local 3'],
      ],
    )
    const priorId = cues[0].id
    cues[0].text = 'manual edit'
    const repeated = await transcribeTimeline(
      { ...project, sequence: [asset.id, asset.id] },
      'en',
      signal(),
      quiet,
    )
    assert.deepEqual(
      repeated.map((c) => c.start),
      [0.25, 300.25, 301.25, 601.25],
    )
    assert.equal(repeated[0].text, 'local 1')
    assert.notEqual(repeated[0].id, priorId)
    assert.equal((await stat(log)).size, 3)
    assert.equal(uploads.mock.callCount(), 0)

    // Explicit service selection cannot see or overwrite local results.
    delete process.env.CUTFLOW_WHISPER_MODEL
    const remote = await transcribeTimeline(
      project,
      'en',
      signal(),
      quiet,
      undefined,
      undefined,
      approveMockAsr,
    )
    assert.equal(remote[0].text, 'remote')
    assert.equal(uploads.mock.callCount(), 2)
    process.env.CUTFLOW_WHISPER_MODEL = join(dir, 'model.bin')
    assert.equal((await transcribeTimeline(project, 'en', signal(), quiet))[0].text, 'local 1')
    assert.equal((await stat(log)).size, 3)
  },
)

test('remote ASR maps both top-level words and segment-level words, rejects misaligned or incomplete words', async (t) => {
  const { asset, project } = await fixture(t, 4)
  project.sequence.push(asset.id)
  process.env.CUTFLOW_ASR_URL = service
  t.mock.method(globalThis, 'fetch', (_: URL, init: RequestInit) => {
    assert.deepEqual((init.body as FormData).getAll('timestamp_granularities[]'), ['segment', 'word'])
    return Response.json({
      words: [
        { word: 'Here', start: 0.2, end: 0.5 },
        { word: 'now', start: 0.7, end: 1 },
      ],
      segments: [
        { text: 'Here now.', start: 0, end: 1.1 },
        {
          text: '测试',
          start: 1.5,
          end: 2.5,
          words: [
            { word: '测', start: 1.5, end: 2 },
            { word: '试', start: 2, end: 2.5 },
          ],
        },
        { text: 'not a match', start: 3, end: 4, words: [{ word: 'not', start: 3, end: 3.5 }] },
      ],
    })
  })
  const result = await transcribeTimeline(
    project,
    'auto',
    signal(),
    quiet,
    undefined,
    undefined,
    approveMockAsr,
  )
  assert.deepEqual(result[0].words, [
    { text: 'Here', start: 0.2, end: 0.5 },
    { text: 'now', start: 0.7, end: 1 },
  ])
  assert.deepEqual(result[1].words, [
    { text: '测', start: 0, end: 0.5 },
    { text: '试', start: 0.5, end: 1 },
  ])
  assert.equal(result[2].words, undefined)
  assert.deepEqual(result[4].words, result[1].words)
})
