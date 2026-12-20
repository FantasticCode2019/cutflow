import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  appendFile,
  link,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank } from '../src/core/document'
import type { Project } from '../src/core/types'
import { binary, probe } from '../src/desktop/media'
import { AnalysisCache, pruneAnalysisCache } from '../src/desktop/transcriptCache'
import { clearTranscriptCache, transcribeTimeline } from '../src/desktop/transcription'

const signal = () => AbortSignal.timeout(30000)
const posix = { skip: process.platform === 'win32' && 'fixture uses a POSIX shebang' }

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 跨会话-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return { dir, cache: join(dir, 'transcripts-v1') }
}

async function fixture(t: TestContext, duration = 3, silent = false) {
  const { dir, cache } = await folder(t)
  const file = join(dir, 'private-source.mkv')
  const model = join(dir, 'private-model.bin')
  const cli = join(dir, 'private-whisper')
  const calls = join(dir, 'calls')
  for (const key of ['CUTFLOW_WHISPER_MODEL', 'CUTFLOW_WHISPER_BIN', 'CUTFLOW_ASR_URL']) {
    const old = process.env[key]
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
  await writeFile(model, 'weights')
  if (!silent) {
    await writeFile(
      cli,
      `#!/usr/bin/env node
const fs = require('node:fs')
const file = ${JSON.stringify(calls)}
fs.appendFileSync(file, 'x')
const path = process.argv[process.argv.indexOf('-of') + 1]
fs.writeFileSync(path + '.srt', '1\\n00:00:00,250 --> 00:00:01,500\\nchunk ' + fs.statSync(file).size)
`,
      { mode: 0o700 },
    )
  }
  process.env.CUTFLOW_WHISPER_MODEL = model
  process.env.CUTFLOW_WHISPER_BIN = silent ? process.execPath : cli
  process.env.CUTFLOW_ASR_URL = 'https://speech.invalid/v1'
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=s=32x32:r=1:d=' + duration,
    '-f',
    'lavfi',
    '-i',
    (silent ? 'anullsrc' : 'sine') + '=r=16000:d=' + duration,
    '-c:a',
    'pcm_s16le',
    '-c:v',
    'mpeg4',
    file,
  ])
  const asset = await probe(file)
  const project: Project = { ...blank(), assets: [asset], sequence: [asset.id] }
  return { dir, file, model, cli, cache, project, asset, calls }
}

test(
  'completed Whisper windows survive a new process and asset IDs while a cancelled window runs again',
  posix,
  async (t) => {
    const { asset, project, cache, calls, cli } = await fixture(t, 301)
    const stop = new AbortController()
    await assert.rejects(
      transcribeTimeline(
        project,
        'en',
        stop.signal,
        (s) => {
          if (s.includes('2 / 2')) stop.abort()
        },
        cache,
      ),
      { name: 'AbortError' },
    )
    assert.equal((await stat(calls)).size, 1)
    const [name] = await readdir(cache)
    assert.match(name, /^cutflow-whisper-v1-[a-f0-9]{64}\.json$/)
    const data = await readFile(join(cache, name), 'utf8')
    assert.ok(data.includes('chunk 1'))
    assert.doesNotMatch(data, /private-|audio\.wav|RIFF/)
    assert.equal((await stat(cache)).mode & 0o077, 0)
    assert.equal((await stat(join(cache, name))).mode & 0o077, 0)

    asset.id = 'new-session'
    project.sequence = [asset.id]
    const result = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          `
    import {readFileSync} from 'node:fs'
    import {transcribeTimeline} from './src/desktop/transcription.ts'
    const {project,cache}=JSON.parse(readFileSync(0,'utf8'))
    const messages=[]
    const cues=await transcribeTimeline(project,'en',AbortSignal.timeout(30000),m=>messages.push(m),cache)
    console.log(JSON.stringify({messages,cues}))
  `,
        ],
        { input: JSON.stringify({ project, cache }), encoding: 'utf8' },
      ),
    )
    assert.equal(result.messages[0], '复用本机转录缓存 · 1 / 2')
    assert.deepEqual(
      result.cues.map((c: { start: number; text: string }) => [c.start, c.text]),
      [
        [0.25, 'chunk 1'],
        [300.25, 'chunk 2'],
      ],
    )
    assert.equal((await stat(calls)).size, 2)

    project.sequence.push(asset.id)
    project.ranges = [
      { in: 0.5, out: 301 },
      { in: 300, out: 301 },
    ]
    const trimmed = await transcribeTimeline(project, 'en', signal(), () => {}, cache)
    assert.deepEqual(
      trimmed.map((c) => [c.start, c.text]),
      [
        [0.25, 'chunk 3'],
        [299.75, 'chunk 2'],
        [300.75, 'chunk 2'],
      ],
    )
    assert.equal(new Set(trimmed.map((c) => c.id)).size, 3)
    await appendFile(cli, '\n// updated')
    await transcribeTimeline(project, 'en', signal(), () => {}, cache)
    assert.equal((await stat(calls)).size, 5)
  },
)

test('empty windows distinguish language, exact in/out, model, source and clear in-memory entries', async (t) => {
  const { asset, project, cache, file, model } = await fixture(t, 3, true)
  async function hit(language: 'zh' | 'en' = 'zh', persist = true) {
    const messages: string[] = []
    await assert.rejects(
      transcribeTimeline(project, language, signal(), (s) => messages.push(s), persist ? cache : undefined),
      /没有识别到语音/,
    )
    return messages[0].startsWith('复用')
  }
  assert.equal(await hit(), false)
  asset.id = 'reopened'
  project.sequence = [asset.id]
  assert.equal(await hit(), true)
  assert.equal(await hit('en'), false)
  project.ranges = [{ in: 1, out: 3 }]
  assert.equal(await hit(), false)
  project.ranges = [{ in: 1, out: 2 }]
  assert.equal(await hit(), false)
  assert.equal(await hit(), true)
  await appendFile(model, 'new')
  assert.equal(await hit(), false)
  await utimes(file, 1700000000, 1700000000)
  assert.equal(await hit(), false)
  assert.equal(await hit('zh', false), false)
  assert.equal(await hit('zh', false), true)
  await clearTranscriptCache(cache)
  assert.deepEqual(await readdir(cache), [])
  assert.equal(await hit('zh', false), false)
  assert.equal(await hit(), false)
})

test('local speaker tags survive a cache hit and unexpected fields remain excluded', async (t) => {
  const { cache } = await folder(t)
  const speech = new AnalysisCache(cache, 'whisper')
  const silence = new AnalysisCache(cache, 'silence')
  const part = { start: 0, end: 1, text: '欢迎', speaker: '主持人' }
  const parts = [part, { start: 1, end: 2, text: '你好' }]
  await speech.set('tagged', 0, 2, parts)
  assert.deepEqual(await new AnalysisCache(cache, 'whisper').get('tagged', 0, 2), parts)
  for (const invalid of [
    { ...part, speaker: 'bad\nlabel' },
    { ...part, path: 'private' },
  ]) {
    await speech.set('bad', 0, 2, [invalid])
    assert.equal(await speech.get('bad', 0, 2), undefined)
  }
  const extra = { start: 0, end: 1, speaker: '主持人' }
  await silence.set('empty', 0, 2, [extra])
  assert.equal(await silence.get('empty', 0, 2), undefined)
})

test('remote responses neither consume local chunks nor create persistent data', posix, async (t) => {
  const { project, cache, file, model } = await fixture(t)
  const recognize = (dir: string) =>
    transcribeTimeline(
      project,
      'en',
      signal(),
      () => {},
      dir,
      undefined,
      () => true,
    )
  assert.equal((await recognize(cache))[0].text, 'chunk 1')
  delete process.env.CUTFLOW_WHISPER_MODEL
  const mock = t.mock.method(globalThis, 'fetch', () =>
    Response.json({ segments: [{ start: 0, end: 1, text: 'remote', speaker: 'Guest' }] }),
  )
  const [remote] = await recognize(cache)
  assert.equal(remote.text, 'remote')
  assert.equal(remote.speaker, 'Guest')
  await clearTranscriptCache(cache)
  assert.equal((await recognize(cache))[0].text, 'remote')
  assert.equal(mock.mock.callCount(), 2)
  assert.deepEqual(await readdir(cache), [])
  process.env.CUTFLOW_WHISPER_MODEL = model
  // A cache path occupied by a media file cannot prevent local recognition.
  assert.equal((await recognize(file))[0].text, 'chunk 2')
  assert.equal((await probe(file)).kind, 'video')
})

test('corrupt or expired text is skipped, storage kinds are isolated, clear fences older analyses', async (t) => {
  const { dir, cache } = await folder(t)
  const speech = new AnalysisCache(cache, 'whisper')
  const silence = new AnalysisCache(cache, 'silence')
  const parts = [{ start: 2, end: 3, text: 'correct' }]
  const id = ['private-source', 'private-model']
  await speech.set(id, 1, 4, parts)
  const path = join(cache, (await readdir(cache))[0])
  const raw = await readFile(path, 'utf8')
  await writeFile(path, raw.replace('correct', 'tampered'))
  assert.equal(await speech.get(id, 1, 4), undefined)
  await writeFile(path, '{')
  assert.equal(await speech.get(id, 1, 4), undefined)
  await speech.set(id, 1, 4, parts)
  assert.deepEqual(await speech.get(id, 1, 4), parts)
  assert.equal(await silence.get(id, 1, 4), undefined)
  await silence.set(id, 1, 4, [{ start: 2, end: 3 }])
  assert.deepEqual(await silence.get(id, 1, 4), [{ start: 2, end: 3 }])
  await utimes(path, 1700000000, 1700000000)
  await pruneAnalysisCache(cache)
  await assert.rejects(stat(path), { code: 'ENOENT' })
  assert.equal(await speech.get(id, 1, 4), undefined)
  await speech.set(id, 1, 4, [{ start: 0, end: 1, text: 'before' }])
  await speech.set(id, 1, 4, [{ start: 1, end: 2, text: 'x'.repeat(512 * 1024) }])
  assert.equal(await speech.get(id, 1, 4), undefined)

  await writeFile(join(cache, 'unrelated.json'), 'keep')
  const foreign = join(dir, 'original.txt')
  await writeFile(foreign, 'private')
  await link(foreign, path)
  if (process.platform !== 'win32')
    await symlink(foreign, join(cache, 'cutflow-whisper-v1-' + 'a'.repeat(64) + '.json'))
  const pending = speech.set('pending', 1, 4, parts)
  await clearTranscriptCache(cache)
  await pending
  await speech.set('old', 1, 4, parts)
  assert.equal(await readFile(foreign, 'utf8'), 'private')
  assert.equal(await readFile(path, 'utf8'), 'private')
  assert.equal(await readFile(join(cache, 'unrelated.json'), 'utf8'), 'keep')
  assert.equal((await readdir(cache)).length, process.platform === 'win32' ? 2 : 3)
})

test('maintenance limits total chunk count and bytes on the next analysis', async (t) => {
  const { cache } = await folder(t)
  const store = new AnalysisCache(cache, 'silence')
  await store.set('first', 0, 2, [])
  const path = (i: number) => join(cache, 'cutflow-whisper-v1-' + i.toString(16).padStart(64, '0') + '.json')
  for (let i = 0; i < 512; i++) await writeFile(path(i), '{}')
  await store.set('next', 0, 2, [])
  assert.equal((await readdir(cache)).length, 512)
  await clearTranscriptCache(cache)
  for (let i = 0; i < 34; i++) {
    await writeFile(path(i), '{}')
    await truncate(path(i), 512 * 1024)
  }
  await new AnalysisCache(cache, 'silence').get('last', 0, 2)
  let total = 0
  for (const name of await readdir(cache)) total += (await stat(join(cache, name))).size
  assert.ok(total <= 16 * 1024 * 1024)
})
