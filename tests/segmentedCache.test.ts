import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { defaults } from '../src/core/effects'
import { defaultEncoding } from '../src/core/encoding'
import type { SegmentProgress } from '../src/core/segments'
import { binary, probe } from '../src/desktop/media'
import type { RenderOptions } from '../src/desktop/media/output'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { renderDelivery, type ResumeSettings } from '../src/desktop/segmentedExport'

const size = { width: 96, height: 54 }
const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args], { maxBuffer: 8 * 1024 * 1024 })
function source(path: string, seconds: number, hz: number) {
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=96x54:r=24:d=' + seconds,
    '-f',
    'lavfi',
    '-i',
    'sine=f=' + hz + ':r=48000:d=' + seconds,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-c:a',
    'pcm_s16le',
    path,
  )
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-segment-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const directory = join(dir, 'cache')
  const destination = join(dir, '交付.mp4')
  const paths = [join(dir, 'first.mov'), join(dir, 'second.mov')]
  source(paths[0], 10, 330)
  source(paths[1], 12, 660)
  const project = blank()
  const bitmaps: Record<string, string> = {}
  async function reopen() {
    project.assets = await Promise.all(
      paths.map(async (path) => ({ ...(await probe(path)), fingerprint: await mediaFingerprint(path) })),
    )
    project.sequence = project.assets.map((a) => a.id)
  }
  await reopen()
  const run = async (
    options: RenderOptions = {},
    report?: ResumeSettings['report'],
    signal = AbortSignal.timeout(60_000),
  ) => {
    const log: SegmentProgress[] = []
    await renderDelivery(
      project,
      checkProject(project),
      destination,
      size,
      bitmaps,
      () => {},
      signal,
      options,
      {
        seconds: 10,
        directory,
        report: (s) => {
          log.push(s)
          return report?.(s)
        },
      },
    )
    return log.at(-1)!
  }
  const cacheFiles = async (ext: string) =>
    (await readdir(directory)).filter((name) => name.endsWith('.' + ext)).map((name) => join(directory, name))
  return { dir, paths, destination, project, bitmaps, reopen, run, cacheFiles }
}

function reused(progress: SegmentProgress, count: number, audio: boolean) {
  assert.ok(['join', 'complete'].includes(progress.stage), JSON.stringify(progress))
  assert.equal(progress.completed, 3)
  assert.equal(progress.reused, count)
  assert.equal(progress.audioReused, audio)
}

test('cancellation preserves the old movie and finished pieces survive reopening under fresh asset IDs', async (t) => {
  const { destination, project, run, cacheFiles, reopen } = await fixture(t)
  await writeFile(destination, 'old')
  const stop = new AbortController()
  await assert.rejects(
    run(
      {},
      (s) => {
        if (s.completed === 1) stop.abort()
      },
      stop.signal,
    ),
    { name: 'AbortError' },
  )
  assert.equal(await readFile(destination, 'utf8'), 'old')
  const files = await cacheFiles('mp4')
  assert.equal(files.length, 1)
  assert.equal((await cacheFiles('m4a')).length, 0)
  const oldIds = project.sequence
  await reopen()
  assert.notDeepEqual(project.sequence, oldIds)
  project.revision++
  project.name = '另存为'
  reused(await run(), 1, false)
  reused(await run(), 3, true)
  const previous = await readFile(destination)
  // A damaged file and a torn receipt must each invalidate only their own piece.
  const other = (await cacheFiles('mp4')).find((name) => name !== files[0])!
  const bytes = await readFile(files[0])
  bytes[bytes.length - 1] ^= 1
  await writeFile(files[0], bytes)
  await writeFile(other.replace(/\.mp4$/, '.json'), '{')
  reused(await run(), 1, true)
  assert.ok((await readFile(destination)).equals(previous))
  // A verified file can still change before the mux starts. Stop that
  // publication, then repair only the affected soundtrack on the next run.
  const [sound] = await cacheFiles('m4a')
  await assert.rejects(
    run({}, async (s) => {
      if (s.stage === 'join') await writeFile(sound, 'truncated')
    }),
    /缓存/,
  )
  assert.ok((await readFile(destination)).equals(previous))
  reused(await run(), 3, false)
})

test('a changed caption bitmap, mix or compression setting invalidates only its dependent tracks', async (t) => {
  const { project, bitmaps, destination, run } = await fixture(t)
  project.operations.push({
    id: 'end-card',
    kind: 'caption',
    status: 'applied',
    start: 20.5,
    end: 21.5,
    text: 'end',
  })
  const png = (color: string) =>
    'data:image/png;base64,' +
    ff(
      '-f',
      'lavfi',
      '-i',
      'color=' + color + ':s=96x54',
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      '-',
    ).toString('base64')
  bitmaps['end-card'] = png('red')
  reused(await run(), 0, false)
  bitmaps['end-card'] = png('blue')
  reused(await run(), 2, true)
  const pixel = ff(
    '-ss',
    '21',
    '-i',
    destination,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-',
  )
  assert.ok(pixel[2] > 200 && pixel[0] < 30)
  project.operations.push({
    id: 'eq',
    kind: 'effect',
    effect: 'eq',
    status: 'applied',
    start: 2,
    end: 16,
    params: defaults('eq'),
  })
  reused(await run(), 3, false)
  reused(await run({ encoding: { ...defaultEncoding, quality: 'compact' } }), 0, true)
})

test('renames and substitutions only invalidate affected sources and a last-second swap prevents publication', async (t) => {
  const { dir, paths, destination, run, reopen } = await fixture(t)
  reused(await run(), 0, false)
  const a = join(dir, '改名.mov')
  await rename(paths[0], a)
  await assert.rejects(run())
  paths[0] = a
  await reopen()
  reused(await run(), 2, false)
  const previous = await readFile(destination)
  const replacement = join(dir, 'replacement.mov')
  source(replacement, 10, 880)
  await assert.rejects(
    run({}, async (s) => {
      if (s.stage === 'join') await rename(replacement, a)
    }),
    /素材发生变化/,
  )
  await assert.rejects(run(), /素材已移动或内容已变更/)
  assert.ok((await readFile(destination)).equals(previous))
  await reopen()
  reused(await run(), 2, false)
  assert.ok(!(await readFile(destination)).equals(previous))
})

test('a temporal filter falls back to the continuous path without reading or writing segmented media', async (t) => {
  const { dir, project, destination, run } = await fixture(t)
  project.operations.push({
    id: 'temporal',
    kind: 'effect',
    effect: 'denoise',
    status: 'applied',
    start: 0,
    end: 22,
    params: defaults('denoise'),
  })
  const progress = await run()
  assert.equal(progress.stage, 'continuous')
  assert.match(progress.reason ?? '', /降噪/)
  assert.equal((await readdir(dir)).includes('cache'), false)
  assert.ok((await readFile(destination)).length > 0)
})

test('simultaneous desktop and CLI exports share a cold cache without replacing verified parts', async (t) => {
  const { dir, project, bitmaps, cacheFiles } = await fixture(t)
  const paint = (name: string) =>
    renderDelivery(
      project,
      checkProject(project),
      join(dir, name + '.mp4'),
      size,
      bitmaps,
      () => {},
      AbortSignal.timeout(60000),
      {},
      { directory: join(dir, 'cache'), seconds: 10 },
    )
  await Promise.all([paint('left'), paint('right')])
  assert.deepEqual(await readFile(join(dir, 'left.mp4')), await readFile(join(dir, 'right.mp4')))
  assert.equal((await cacheFiles('mp4')).length, 3)
  assert.equal((await cacheFiles('m4a')).length, 1)
  assert.equal((await cacheFiles('lock')).length, 0)
})
