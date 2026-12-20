import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFile, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Asset } from '../src/core/types'
import { sceneIndex } from '../src/desktop/creativeMedia'
import { binary, probe } from '../src/desktop/media'
import { indexSpeech, readMediaIndex } from '../src/desktop/mediaIndex'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { AnalysisCache, clearAnalysisCache } from '../src/desktop/transcriptCache'

const signal = () => AbortSignal.timeout(30_000)
const progress = () => {}
const deny = async () => false
const approveMock = async () => true

async function source(t: TestContext, seconds = 2) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-台词索引-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'private-video.mov')
  const cache = join(dir, 'analysis')
  if (seconds) {
    // A distinct level after 300 seconds catches an accidental full-file upload
    // or a second window incorrectly anchored at the start of the source.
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
      'aevalsrc=0.25+floor(t/300)/4:s=16000:d=' + seconds,
      '-c:v',
      'mpeg4',
      '-c:a',
      'pcm_s16le',
      file,
    ])
  } else await writeFile(file, 'fake-video')
  const metadata: Asset = seconds
    ? await probe(file)
    : {
        kind: 'video',
        width: 32,
        height: 32,
        url: '',
        fps: 1,
        hasAudio: true,
        id: 'asset',
        name: 'private',
        path: file,
        duration: 902,
      }
  const asset = { ...metadata, fingerprint: await mediaFingerprint(file) }
  const saved = { ...process.env }
  t.after(() => {
    process.env = saved
  })
  delete process.env.CUTFLOW_WHISPER_MODEL
  delete process.env.CUTFLOW_ASR_KEY
  process.env.CUTFLOW_ASR_URL = 'https://asr.invalid/v1'
  return { dir, file, asset, cache }
}

test('read-only source lookup aggregates sparse scene windows across session IDs and never invents coverage', async (t) => {
  const { asset, cache, file } = await source(t, 0)
  t.mock.method(globalThis, 'fetch', () => assert.fail('index lookup must stay offline'))
  const read = () => readMediaIndex(cache, { ...asset, id: 'reopened' }, signal())
  assert.deepEqual((await read()).shots, [])
  await assert.rejects(readdir(cache), { code: 'ENOENT' })
  const begin = { start: 0, end: 300, text: '打开浏览器' }
  const last = { start: 900, end: 902, text: '设置界面' }
  for (const [part, shot] of [
    [3, last],
    [0, begin],
  ] as const) {
    const { token } = await sceneIndex(cache, asset, part, signal())
    await sceneIndex(cache, asset, part, signal(), { token, shots: [shot] })
  }
  const index = await read()
  assert.equal(index.assetId, 'reopened')
  assert.deepEqual(index.shotRanges, [
    { start: 0, end: 300 },
    { start: 900, end: 902 },
  ])
  assert.deepEqual(index.shots, [begin, last])
  assert.deepEqual(index.speechRanges, [])
  const bytes = (await readdir(cache)).map((name) => join(cache, name))
  await writeFile(bytes[0], '{')
  assert.equal((await read()).shots.length, 1)
  await utimes(bytes[1], 1500000000, 1500000000)
  assert.deepEqual((await read()).shots, [])
  await appendFile(file, 'changed')
  assert.match((await read()).error!, /素材已变化/)
  assert.match((await readMediaIndex(cache, { ...asset, offline: true }, signal())).error!, /离线/)
  await assert.rejects(readMediaIndex(cache, asset, AbortSignal.abort()), { name: 'AbortError' })
})

test('speech indexing requires consent, sends just the chosen window and retains only source-relative lines', async (t) => {
  const { asset, cache } = await source(t, 302)
  const original = structuredClone(asset)
  const mock = t.mock.method(globalThis, 'fetch', async (_url: URL, options: RequestInit) => {
    const form = options.body as FormData
    const audio = form.get('file') as File
    const wav = Buffer.from(await audio.arrayBuffer())
    const raw = wav.subarray(wav.indexOf('data') + 8)
    assert.equal(raw.length, 2 * 16000 * 2)
    assert.equal(raw.readInt16LE(0), 16384)
    assert.equal(raw.readInt16LE(raw.length - 2), 16384)
    assert.ok(!wav.includes('private-video'))
    assert.equal(form.has('language'), false)
    return Response.json({
      segments: [
        {
          start: 0.25,
          end: 1.5,
          text: '登录',
          speaker: '主持人',
          words: [{ start: 0.25, end: 1.5, word: '登录' }],
        },
      ],
    })
  })
  const index = (authorize: (detail: string) => Promise<boolean>) =>
    indexSpeech(cache, asset, 1, signal(), progress, authorize)
  await assert.rejects(index(deny), /未授权/)
  const permission = new Error('remote denied')
  await assert.rejects(
    index(async () => {
      throw permission
    }),
    (err) => err === permission,
  )
  assert.equal(mock.mock.callCount(), 0)
  const result = await index(async (detail) => {
    assert.match(detail, /原片区间 300 至 302 秒/)
    assert.match(detail, /asr\.invalid/)
    assert.match(detail, /2\.000 秒/)
    assert.doesNotMatch(detail, /private-video/)
    return true
  })
  assert.deepEqual(result.speechRanges, [{ start: 300, end: 302 }])
  assert.deepEqual(result.speech, [{ start: 300.25, end: 301.5, text: '登录', speaker: '主持人' }])
  assert.deepEqual(asset, original)
  const names = await readdir(cache)
  assert.equal(names.length, 1)
  assert.match(names[0], /^cutflow-speech-v1-[a-f0-9]{64}\.json$/)
  const json = await readFile(join(cache, names[0]), 'utf8')
  assert.doesNotMatch(json, /words|private-video|asr.invalid|audio\.wav|RIFF|assetId/)
  const reopened = { ...asset, id: 'next-session' }
  const resumed = await readMediaIndex(cache, reopened, signal())
  assert.deepEqual(resumed, { ...result, assetId: reopened.id })
  assert.deepEqual(await index(async () => assert.fail('cached lines do not need consent')), result)
  assert.equal(mock.mock.callCount(), 1)
  await clearAnalysisCache(cache)
  assert.deepEqual((await readMediaIndex(cache, reopened, signal())).speechRanges, [])
  assert.deepEqual(await readdir(cache), [])
})

test('clearing, cancellation and source changes during ASR leave no speech index', async (t) => {
  const { asset, cache, file } = await source(t)
  const controller = new AbortController()
  let mode = 'clear'
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    if (mode === 'clear') await clearAnalysisCache(cache)
    else if (mode === 'cancel') controller.abort()
    else await appendFile(file, 'replaced')
    return Response.json({ segments: [{ start: 0, end: 1, text: '不应复用' }] })
  })
  await assert.rejects(indexSpeech(cache, { ...asset, hasAudio: false }, 0, signal(), progress, deny), /音轨/)
  await assert.rejects(indexSpeech(cache, asset, 1, signal(), progress, deny), /片段/)
  await assert.rejects(indexSpeech(cache, asset, 0, AbortSignal.abort(), progress, deny), {
    name: 'AbortError',
  })
  assert.equal(mock.mock.callCount(), 0)
  const index = () => indexSpeech(cache, asset, 0, controller.signal, progress, approveMock)
  await assert.rejects(index(), /清理/)
  mode = 'replace'
  await assert.rejects(index(), /变化/)
  asset.fingerprint = await mediaFingerprint(file)
  mode = 'cancel'
  await assert.rejects(index(), { name: 'AbortError' })
  assert.equal(mock.mock.callCount(), 3)
  assert.deepEqual(await readdir(cache), [])
})

test('speech lookup rejects extra persisted fields, and replacement before confirmation stops the request', async (t) => {
  const { asset, cache, file } = await source(t)
  await assert.rejects(
    indexSpeech(file, asset, 0, signal(), progress, async () =>
      assert.fail('invalid cache directory must precede any upload'),
    ),
    /目录不可写/,
  )
  t.mock.method(globalThis, 'fetch', () => assert.fail('source changed while waiting'))
  const speech = new AnalysisCache(cache, 'speech')
  const line = { start: 0, end: 1, text: '私有', words: [{ start: 0, end: 1, text: '私有' }] }
  await speech.set('test', 0, 2, [line])
  assert.equal(await speech.get('test', 0, 2), undefined)
  await assert.rejects(
    indexSpeech(cache, asset, 0, signal(), progress, async () => {
      await appendFile(file, 'changed')
      return true
    }),
    /变化/,
  )
  assert.deepEqual(await readdir(cache), [])
})
