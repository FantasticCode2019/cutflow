import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { run } from '../src/desktop/media/runtime'
import { scanQuality } from '../src/desktop/qualityScan'

const signal = () => AbortSignal.timeout(60_000)
async function fixture(t: TestContext, video: string, audio?: string, mp4 = false) {
  const dir = await mkdtemp(join(tmpdir(), '成片检查 质检-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const file = join(dir, mp4 ? '开场.mp4' : '测试 & 片段.mov')
  await run(
    'ffmpeg',
    [
      '-f',
      'lavfi',
      '-i',
      video,
      ...(audio ? ['-f', 'lavfi', '-i', audio, '-c:a', mp4 ? 'aac' : 'pcm_s16le'] : []),
      '-c:v',
      'libx264',
      '-crf',
      '0',
      '-threads',
      '1',
      '-metadata',
      'title=lavfi.black_start=0 silence_start: 0',
      file,
    ],
    { signal: signal() },
  )
  return { file, dir }
}
const source = 'testsrc2=s=64x48:r=10:d=5'

test('a single quality scan times interior freezes, exact half-second black edges, silence and stereo sample peaks', async (t) => {
  const { file, dir } = await fixture(
    t,
    source +
      ",drawbox=c=black:t=fill:enable='lt(t,0.5)+gte(t,4.5)',drawbox=c=red:t=fill:enable='between(t,1,2.99)'",
    // Opposite polarities would cancel if the scan downmixed to mono.
    "aevalsrc='if(between(t,2.25,2.75),0.95,-0.001)|if(between(t,2.25,2.75),-0.95,0.001)':s=44100:d=5",
  )
  const before = await readFile(file)
  const progress: number[] = []
  const result = await scanQuality(file, signal(), (v) => progress.push(v))
  assert.equal(progress[0], 0)
  assert.equal(progress.at(-1), 1)
  assert.ok(progress.every((v, i) => !i || v > progress[i - 1]))
  assert.equal(result.duration, 5)
  assert.equal(result.hasAudio, true)
  assert.deepEqual(
    result.issues.map(({ kind, start, end }) => [kind, +start.toFixed(3), +end.toFixed(3)]),
    [
      ['black', 0, 0.5],
      ['silence', 0, 2.25],
      ['freeze', 1, 3],
      ['peak', 2.2, 2.8],
      ['silence', 2.75, 5],
      ['black', 4.5, 5],
    ],
  )
  const peak = result.issues[3].peakDb!
  assert.ok(peak > -0.46 && peak < -0.44)
  assert.equal(result.truncated, undefined)
  assert.deepEqual(await readFile(file), before)
  assert.deepEqual(await readdir(dir), ['测试 & 片段.mov'])
})

test('intentional black has no duplicate freeze; trailing AAC silence ends at the final video frame', async (t) => {
  const { file } = await fixture(t, 'color=black:s=64x48:r=25:d=2', 'anullsrc=cl=stereo:r=48000:d=2', true)
  assert.deepEqual(await scanQuality(file, signal()), {
    duration: 2,
    hasAudio: true,
    issues: [
      { kind: 'black', start: 0, end: 2 },
      { kind: 'silence', start: 0, end: 2 },
    ],
  })
})

test('a trailing two-second freeze on a silent video is detected without inventing an audio track', async (t) => {
  const { file } = await fixture(
    t,
    source + ",drawbox=c=black:t=fill:enable='lt(t,0.4)',drawbox=c=red:t=fill:enable='gte(t,3)'",
  )
  assert.deepEqual(await scanQuality(file, signal()), {
    duration: 5,
    hasAudio: false,
    issues: [{ kind: 'freeze', start: 3, end: 5 }],
  })
})

test('peak flood is bounded independently of video warnings and signals incomplete review', async (t) => {
  const { file } = await fixture(
    t,
    'color=red:s=64x48:r=10:d=22',
    "aevalsrc='if(lt(mod(t,0.2),0.07),0.95,0)':s=44000:d=22",
  )
  const r = await scanQuality(file, signal())
  assert.equal(r.issues.filter((i) => i.kind === 'peak').length, 100)
  assert.deepEqual(
    r.issues.find((i) => i.kind === 'freeze'),
    { kind: 'freeze', start: 0, end: 22 },
  )
  assert.equal(r.truncated, true)
})

test('no video, unavailable input and cancellation never produce a passing report', async (t) => {
  const { file, dir } = await fixture(t, source)
  const wav = join(dir, 'audio.wav')
  await run('ffmpeg', ['-f', 'lavfi', '-i', 'sine=d=0.5', wav], { signal: signal() })
  await assert.rejects(scanQuality(wav, signal()), /视频轨道/)
  await assert.rejects(scanQuality(dir, signal()), /本地视频/)
  await assert.rejects(scanQuality(file + '.missing', signal()), { code: 'ENOENT' })
  await assert.rejects(scanQuality(file, AbortSignal.abort()), { name: 'AbortError' })
  const controller = new AbortController()
  await assert.rejects(
    scanQuality(file, controller.signal, (v) => {
      if (v > 0 && v < 1) controller.abort()
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual((await scanQuality(file, signal())).issues, [])
})
