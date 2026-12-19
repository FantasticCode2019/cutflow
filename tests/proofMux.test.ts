import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { binary, probe, render } from '../src/desktop/media'
import { joinProofs } from '../src/desktop/proofMux'

const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args], { maxBuffer: 4 * 1024 * 1024 })
const signal = () => AbortSignal.timeout(30_000)
const name = (s: string) => createHash('sha256').update(s).digest('hex') + '.mp4'
const audio = (path: string) => ff('-i', path, '-ac', '1', '-ar', '48000', '-f', 's16le', '-')
const video = (path: string) =>
  ff('-i', path, '-fps_mode', 'passthrough', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-')

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "cutflow 预览 ' # -"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cache = join(dir, 'proofs-v1')
  await mkdir(cache)
  const path = join(dir, 'source.mov')
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=160x90:r=30:d=2',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.15*sin(2*PI*t*(350+950*t)):s=48000:d=2',
    '-c:v',
    'libx264',
    '-c:a',
    'pcm_s16le',
    path,
  )
  const a = await probe(path)
  const p = { ...blank(), assets: [a], sequence: [a.id] }
  const output = join(cache, name('playable'))
  async function part(fromFrame: number, toFrame: number) {
    const file = join(cache, name(fromFrame + '-' + toFrame))
    await render(p, checkProject(p), file, { width: 160, height: 90 }, {}, () => {}, signal(), {
      preview: { scale: 0.5, window: { fromFrame, toFrame }, intermediate: true },
    })
    return file
  }
  return { dir, cache, output, part }
}

test('proof mux copies exact H.264 pictures and keeps audio on the sample clock across short, repeated and reordered clips', async (t) => {
  const { part, output } = await fixture(t)
  const short = await part(8, 9)
  const pair = await part(4, 6)
  const middle = await part(26, 54)
  const beginning = await part(0, 23)
  const files = [short, middle, pair, short, beginning, pair, short]
  const count = 1 + 28 + 2 + 1 + 23 + 2 + 1
  const expectedAudio = Buffer.concat(files.map(audio))
  const expectedFrames = Buffer.concat(files.map(video))
  assert.equal(expectedAudio.length, count * 1600 * 2)
  const args: string[][] = []
  const trace = channel('tracing:child_process.spawn:start')
  const record = (event: unknown) => {
    const { process } = event as { process: { spawnargs: string[] } }
    if (process.spawnargs.includes('concat')) args.push(process.spawnargs)
  }
  trace.subscribe(record)
  try {
    await joinProofs(files, output, count, signal())
  } finally {
    trace.unsubscribe(record)
  }
  assert.equal(args.length, 1)
  assert.equal(args[0][args[0].indexOf('-c:v') + 1], 'copy')
  assert.equal(args[0][args[0].indexOf('-c:a') + 1], 'aac')
  assert.ok(video(output).equals(expectedFrames))
  const actual = audio(output)
  // AAC is lossy, but an encoder priming gap or a clock slip at a join
  // would shift the chirp's phase and cause a large error in that frame.
  for (let n = 0; n < count; n++) {
    let error = 0,
      energy = 0
    for (let i = n * 1600; i < (n + 1) * 1600; i++) {
      const value = expectedAudio.readInt16LE(i * 2)
      energy += value * value
      error += (value - actual.readInt16LE(i * 2)) ** 2
    }
    assert.ok(error / energy < 0.03, `frame ${n} has relative error ${error / energy}`)
  }
  assert.equal((await probe(output)).duration, Number((count / 30).toFixed(6)))
})

test('proof mux refuses unsafe names, cleans cancelled or failed joins and protects a previous output', async (t) => {
  const { part, dir, cache, output } = await fixture(t)
  const file = await part(0, 10)
  const corrupt = join(cache, name('broken'))
  await writeFile(corrupt, 'broken')
  await writeFile(output, 'previous preview')
  const before = (await readdir(cache)).sort()
  await assert.rejects(joinProofs([], output, 0, signal()), /帧数/)
  await assert.rejects(joinProofs([file], file, 10, signal()), /文件无效/)
  await assert.rejects(joinProofs([file, join(dir, name('outside'))], output, 10, signal()), /文件无效/)
  await assert.rejects(joinProofs([join(cache, "x.mp4'\nfile 'x.mp4")], output, 10, signal()), /文件无效/)
  await assert.rejects(joinProofs([file, corrupt], output, 20, signal()))
  await assert.rejects(joinProofs([file], output, 11, signal()), /校验失败/)
  const controller = new AbortController()
  const trace = channel('tracing:child_process.spawn:start')
  const cancel = () => queueMicrotask(() => controller.abort())
  trace.subscribe(cancel)
  try {
    await assert.rejects(joinProofs([file, file], output, 20, controller.signal), { name: 'AbortError' })
  } finally {
    trace.unsubscribe(cancel)
  }
  assert.equal(await readFile(output, 'utf8'), 'previous preview')
  assert.deepEqual((await readdir(cache)).sort(), before)
})
