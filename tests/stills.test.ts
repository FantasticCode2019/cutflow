import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rename, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { effectDraft } from '../src/core/effects'
import { batchExport } from '../src/desktop/delivery'
import { binary, prepare, probe, render } from '../src/desktop/media'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
const signal = () => AbortSignal.timeout(60_000)
const quiet = () => {}
const size = { width: 240, height: 160 }

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 静态图片-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const photo = join(dir, 'red.png')
  ff('-f', 'lavfi', '-i', 'color=red:s=240x160', '-frames:v', '1', photo)
  return { dir, photo }
}

async function sources(t: TestContext) {
  const { dir, photo } = await fixture(t)
  const file = join(dir, 'blue.mp4')
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=240x160:r=30:d=2',
    '-f',
    'lavfi',
    '-i',
    'sine=d=2',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    file,
  )
  const image = await probe(photo)
  const video = await probe(file)
  const project = { ...blank(), assets: [video, image], sequence: [video.id] }
  return { dir, project, image, video, out: join(dir, 'out.mp4') }
}

function pixels(path: string, x: number, y: number) {
  const data = ff('-i', path, '-vf', `crop=2:2:${x}:${y}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  return Array.from({ length: data.length / 12 }, (_, i) =>
    data[i * 12] > 220 ? 'R' : data[i * 12 + 2] > 220 ? 'B' : '?',
  ).join('')
}

function audio(path: string) {
  const pcm = ff('-i', path, '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
  return (time: number) => {
    let peak = 0
    for (let i = time * 16000; i < time * 16000 + 1600; i += 2)
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)))
    return peak
  }
}

test('PNG, JPEG and WebP import as 5-second silent shots with reusable seekable proxies', async (t) => {
  const { dir, photo } = await fixture(t)
  for (const ext of ['PNG', 'jpg', 'JPEG', 'webp']) {
    const file = join(dir, '照片 100% %03d.' + ext)
    const tmp = join(dir, 'temp.' + ext)
    ff('-i', photo, '-frames:v', '1', tmp)
    await rename(tmp, file)
    const image = await probe(file)
    assert.deepEqual(
      [image.still, image.duration, image.kind, image.hasAudio, image.fps],
      [true, 5, 'video', false, 30],
    )
    const preview = await prepare(image, dir, signal())
    assert.equal(image.path, file)
    assert.match(preview.path, /\.mp4$/)
    assert.match(preview.poster!, /^data:image\/jpeg;base64,/)
    assert.equal(preview.peaks, undefined)
    const proxy = await probe(preview.path)
    assert.deepEqual(
      [proxy.width, proxy.height, proxy.fps, proxy.duration, proxy.hasAudio],
      [240, 160, 30, 5, false],
    )
    assert.equal(pixels(preview.path, 10, 10), 'R'.repeat(150))
    assert.equal((await prepare(structuredClone(image), dir, signal())).path, preview.path)
  }
})

test('portrait JPEG orientation is applied once to both the original dimensions and its proxy', async (t) => {
  const { dir, photo } = await fixture(t)
  const path = join(dir, 'portrait.jpg')
  const jpeg = ff('-i', photo, '-frames:v', '1', '-c:v', 'mjpeg', '-f', 'image2pipe', '-')
  // EXIF APP1 segment with orientation 6 (rotate clockwise 90 degrees).
  const exif = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex')
  await writeFile(path, Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]))
  const original = await probe(path)
  const proxy = await probe((await prepare(original, dir, signal())).path)
  for (const image of [original, proxy]) assert.deepEqual([image.width, image.height], [160, 240])
})

test('transparent pixels are black in the opaque proxy and preserve the underlying picture in PiP', async (t) => {
  const { dir, project, out } = await sources(t)
  const file = join(dir, 'transparent.png')
  ff('-f', 'lavfi', '-i', 'color=red@0:s=240x160,format=rgba', '-frames:v', '1', file)
  const image = await probe(file)
  const proxy = await prepare(image, dir, signal())
  const pixel = ff(
    '-i',
    proxy.path,
    '-vf',
    'crop=2:2',
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  )
  assert.ok(pixel.length && pixel.every((n) => n < 8))
  project.assets.push(image)
  const pip = effectDraft('pip', project, 0, 2)
  pip.assetId = image.id
  pip.params!.width = 100
  project.operations = [pip]
  await render(project, checkProject(project), out, size, {}, quiet, signal())
  assert.equal(pixels(out, 20, 20), 'B'.repeat(60))
})

test('still cuts and speed changes hold the original picture for exact frames and pad only its own audio', async (t) => {
  const { dir, project, image, video, out } = await sources(t)
  const proxy = await prepare(image, dir, signal())
  await writeFile(proxy.path, 'invalid proxy must not be used for output')
  project.sequence = [video.id, image.id, video.id]
  project.ranges = [
    { in: 0, out: 0.5 },
    { in: 1, out: 4 },
    { in: 1, out: 1.5 },
  ]
  project.operations = [
    { id: 'speed', kind: 'speed', status: 'applied', start: 0.5, end: 3.5, value: 2 },
    { id: 'cut', kind: 'cut', status: 'applied', start: 1, end: 2 },
  ]
  await render(project, checkProject(project), out, size, {}, quiet, signal())
  assert.equal(pixels(out, 120, 80), 'B'.repeat(15) + 'R'.repeat(30) + 'B'.repeat(15))
  const peak = audio(out)
  assert.ok(peak(0.2) > 1000 && peak(1.7) > 1000)
  assert.equal(peak(1), 0)
})

test('stills as B-roll and PiP honor nonzero in-points without replacing the main soundtrack', async (t) => {
  const { project, image, out } = await sources(t)
  const pip = effectDraft('pip', project, 1, 1.5)
  Object.assign(pip.params!, { x: 0, y: 0, width: 50, offset: 4 })
  project.operations = [
    {
      id: 'cover',
      kind: 'overlay',
      status: 'applied',
      assetId: image.id,
      start: 0,
      end: 0.5,
      mediaOffset: 4,
    },
    pip,
  ]
  await render(project, checkProject(project), out, size, {}, quiet, signal())
  assert.equal(pixels(out, 20, 20), ('R'.repeat(15) + 'B'.repeat(15)).repeat(2))
  assert.equal(pixels(out, 200, 100), 'R'.repeat(15) + 'B'.repeat(45))
  const peak = audio(out)
  for (const second of [0.2, 0.7, 1.2, 1.7]) assert.ok(peak(second) > 1000)
})

test('a standalone photo can be batch exported with vertical framing and silent stereo', async (t) => {
  const { dir, photo } = await fixture(t)
  const image = await probe(photo)
  const output = await batchExport({ ...blank(), assets: [image] }, dir, 720, 'shorts', quiet, signal())
  const path = join(output, (await readdir(output))[0])
  const meta = await probe(path)
  assert.deepEqual([meta.width, meta.height, meta.duration, meta.hasAudio], [720, 1280, 5, true])
  assert.equal(pixels(path, 10, 10), 'R'.repeat(150))
  assert.equal(audio(path)(4), 0)
})

test('reject animation, mismatched formats, multi-frame JPEG and oversized images before preview', async (t) => {
  const { dir, photo } = await fixture(t)
  const animation = join(dir, 'animated.png')
  const webp = join(dir, 'animated.webp')
  const jpg = join(dir, 'multiframe.jpg')
  const src = ['-f', 'lavfi', '-i', 'testsrc=s=80x60:r=2:d=1']
  ff(...src, '-f', 'apng', animation)
  ff(...src, '-c:v', 'libwebp_anim', webp)
  await assert.rejects(probe(animation), /动画图片/)
  await assert.rejects(probe(webp), /动画图片/)
  ff(...src, '-c:v', 'mjpeg', '-f', 'mjpeg', jpg)
  await assert.rejects(probe(jpg), /单帧/)
  await writeFile(jpg, await readFile(photo))
  await assert.rejects(probe(jpg), /扩展名/)
  const bytes = await readFile(photo)
  for (const [width, height] of [
    [16385, 2],
    [8000, 6000],
  ]) {
    bytes.writeUInt32BE(width, 16)
    bytes.writeUInt32BE(height, 20)
    await writeFile(photo, bytes)
    await assert.rejects(probe(photo), /尺寸过大/)
  }
  await truncate(photo, 64 * 1024 * 1024 + 1)
  await assert.rejects(probe(photo), /64 MiB/)
})
