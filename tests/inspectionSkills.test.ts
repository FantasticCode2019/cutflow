import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { probe } from '../src/desktop/media/assets'
import { input, run } from '../src/desktop/media/runtime'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { executeSkill } from '../src/desktop/skills/execute'
import { mediaFacts } from '../src/desktop/skills/mediaFacts'

const sample = 'samples/veo_sea.mp4'
async function workdir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'Cutflow 媒体核验-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

async function asset(path = sample) {
  return { ...(await probe(path)), fingerprint: await mediaFingerprint(path) }
}

const signal = () => AbortSignal.timeout(60000)
const hashes = (path: string) =>
  run('ffmpeg', [
    ...input(path),
    '-map',
    '0:V:0',
    '-map',
    '0:a:0',
    '-c',
    'copy',
    '-f',
    'streamhash',
    '-hash',
    'sha256',
    'pipe:1',
  ])

test('MP4 metadata writes, preserves and clears real chapters while copying every media packet', async (t) => {
  const dir = await workdir(t)
  const source = await asset()
  const title = '交付 ; = # \\ 章节'
  const fields = {
    title,
    artist: '演示',
    album: '课件',
    date: '2026-12-19',
    genre: 'Tutorial',
    comment: '第 1 集',
  }
  const result = await executeSkill(
    {
      tool: 'metadata',
      inputs: [source],
      params: { ...fields, chapters: '0:00 开场\r\n00:00:01.125 ' + title },
      signal: signal(),
    },
    dir,
  )
  const first = await asset(result.file!)
  const saved = await mediaFacts(first.path, signal())
  assert.deepEqual(saved.format.tags, fields)
  assert.deepEqual(
    saved.chapters.map((c) => [Number(c.start_time), Number(c.end_time), c.tags?.title]),
    [
      [0, 1.125, '开场'],
      [1.125, source.duration, title],
    ],
  )
  assert.deepEqual(await hashes(first.path), await hashes(sample))
  const details = await executeSkill({ tool: 'probe', inputs: [first], params: {}, signal: signal() })
  assert.match(details.message, /关键帧（秒）　0\.000/)
  assert.match(details.message, /章节 2 个/)
  assert.ok(details.message.includes(title))
  const second = await executeSkill(
    { tool: 'metadata', inputs: [first], params: { artist: '新作者' }, signal: signal() },
    dir,
  )
  assert.deepEqual((await mediaFacts(second.file!, signal())).chapters, saved.chapters)
  const cleared = await executeSkill(
    { tool: 'metadata', inputs: [await asset(second.file!)], params: { clear: 'remove' }, signal: signal() },
    dir,
  )
  const final = await mediaFacts(cleared.file!, signal())
  assert.equal(final.chapters.length, 0)
  assert.equal(final.format.tags?.artist, '新作者')
  assert.equal(final.streams.length, 2)
  assert.deepEqual(await hashes(cleared.file!), await hashes(sample))
  assert.equal(source.fingerprint, await mediaFingerprint(sample))
  assert.equal((await readdir(dir)).length, 3)
})

test('bad metadata and cancellation publish no result and leave no stage behind', async (t) => {
  const dir = await workdir(t)
  const source = await asset()
  const write = (params: Record<string, string>, s = signal()) =>
    executeSkill({ tool: 'metadata', inputs: [source], params, signal: s }, dir)
  await assert.rejects(write({}), /至少/)
  await assert.rejects(write({ title: 'injected\0chapter' }), /参数/)
  await assert.rejects(write({ chapters: '1 缺少开头' }), /第一章/)
  await assert.rejects(write({ chapters: '0 开场\n1.2 第二章\n1.200 第三章' }), /递增/)
  await assert.rejects(write({ chapters: '0 开场\n1:65 时间错误' }), /分和秒/)
  await assert.rejects(write({ chapters: '0 开场\n[CHAPTER]\nSTART=17' }), /章节名/)
  await assert.rejects(write({ chapters: '0 开场\n' + source.duration + ' 已结束' }), /时长/)
  await assert.rejects(write({ clear: 'remove', chapters: '0 开场' }), /清空/)
  await assert.rejects(write({ title: '取消' }, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(await readdir(dir), [])
})

test('offline HTML compares two files, embeds frames, escapes notes and reports preset mismatches', async (t) => {
  const dir = await workdir(t)
  const raw = await asset()
  const path = join(dir, '片尾 & 成片.mp4')
  await run('ffmpeg', ['-f', 'lavfi', '-i', 'color=c=blue:s=180x320:r=30:d=1', '-c:v', 'libx264', path])
  const video = await asset(path)
  const inputs = [raw, video]
  const params = { platform: 'shorts', maxSeconds: 2, maxMiB: 0.1 }
  const result = await executeSkill(
    {
      tool: 'report',
      inputs,
      params: {
        ...params,
        title: '</title><script>alert(1)</script>',
        notes: '<img src="file:///private"> & #\n二次校对',
      },
      signal: signal(),
    },
    dir,
  )
  const html = await readFile(result.file!, 'utf8')
  assert.match(html, /Content-Security-Policy/)
  assert.doesNotMatch(html, /<script>|<img src="file:/)
  assert.ok(!html.includes(dir))
  assert.match(html, /片尾 &amp; 成片/)
  assert.match(html, /&lt;script&gt;/)
  assert.equal(html.match(/src="data:image\/jpeg;base64,/g)?.length, 2)
  assert.match(html, /LUFS/)
  assert.match(html, /dBTP/)
  assert.match(html, /无音轨/)
  assert.match(html, /需核对/)
  const check = await executeSkill({ tool: 'check', inputs, params, signal: signal() })
  assert.match(check.message, /需核对 · 文件大小/)
  assert.match(check.message, /需核对 · 时长/)
  assert.match(check.message, /需核对 · 显示画幅/)
  assert.match(check.message, /通过 · 显示画幅/)
  assert.match(check.message, /需核对 · 音频编码　无音轨/)
  await assert.rejects(
    executeSkill({ tool: 'loudness', inputs: [video], params: {}, signal: signal() }),
    /声音/,
  )
  assert.equal((await readdir(dir)).length, 2)
})

test('loudness reads the actual first track and handles digital silence without numeric artifacts', async (t) => {
  const dir = await workdir(t)
  // A second louder stereo track must not win FFmpeg's automatic stream selection.
  const path = join(dir, '多音轨.mp4')
  await run('ffmpeg', [
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=mono:d=1',
    ...input(sample),
    '-map',
    '1:V:0',
    '-map',
    '0:a:0',
    '-map',
    '1:a:0',
    '-t',
    '1',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    path,
  ])
  const two = await asset(path)
  const tagged = await executeSkill(
    { tool: 'metadata', inputs: [two], params: { title: '多轨测试' }, signal: signal() },
    dir,
  )
  const streams = (await mediaFacts(tagged.file!, signal())).streams
  assert.deepEqual(
    streams.filter((t) => t.codec_type === 'audio').map((t) => t.channels),
    [1, 2],
  )
  const quiet = await executeSkill({
    tool: 'loudness',
    inputs: [two],
    params: {},
    signal: signal(),
  })
  assert.match(quiet.message, /静音/)
  assert.doesNotMatch(quiet.message, /NaN|Infinity/)
  const sampleLevels = await executeSkill({
    tool: 'loudness',
    inputs: [await asset()],
    params: {},
    signal: signal(),
  })
  assert.match(sampleLevels.message, /-[\d.]+ LUFS/)
  assert.match(sampleLevels.message, /-[\d.]+ dBTP/)
})

test('verify exercises native clip copy, transcode, track readback, decode, thumbnails and audio', async () => {
  const inputs = [await asset()]
  const result = await executeSkill({ tool: 'verify', inputs, params: { seconds: 1 }, signal: signal() })
  assert.match(result.message, /0 项失败/)
  assert.match(result.message, /H\.264 \/ AAC/)
  assert.match(result.message, /通过 · 缩略图/)
  assert.match(result.message, /通过 · 静音检测/)
  const fast = await executeSkill({ tool: 'verify', inputs, params: { mode: 'quick' }, signal: signal() })
  assert.match(fast.message, /通过 · 成片完整解码/)
  assert.doesNotMatch(fast.message, /缩略图|静音检测|失败 ·/)
})
