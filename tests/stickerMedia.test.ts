import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { blank, checkProject, serialize } from '../src/core/document'
import { newSticker, splitLayer } from '../src/core/layerEditing'
import { maxGifBytes } from '../src/core/stickers'
import { AssetRegistry, validMedia } from '../src/desktop/assetRegistry'
import { ExportQueue } from '../src/desktop/exportQueue'
import { binary, probe, render } from '../src/desktop/media'
import { checkGifHeader, gifTiming } from '../src/desktop/media/gif'
import { openProject } from '../src/desktop/openProject'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { mediaResponse } from '../src/desktop/streams'

const size = { width: 96, height: 64 }
const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 贴纸-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '贴纸.GIF')
  // One pass, unequal frame delays and a transparent left half.
  ff(
    '-f',
    'lavfi',
    '-i',
    "color=red:s=96x64:d=0.4:r=5,format=rgba,drawbox=c=lime:t=fill:enable='gte(t,0.2)',drawbox=x=0:y=0:w=48:h=64:c=red@0:t=fill:replace=1",
    '-filter_complex',
    'split[a][b];[a]palettegen[p];[b][p]paletteuse',
    '-loop',
    '-1',
    '-final_delay',
    '30',
    path,
  )
  return { dir, path }
}

// Decode the entire strip at two coordinates to catch single-frame phase errors.
function strip(file: string, x: number) {
  const pixels = ff('-i', file, '-vf', 'crop=2:2:' + x + ':32', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  let colors = ''
  for (let i = 0; i < pixels.length; i += 12) {
    const rgb = pixels.subarray(i, i + 3)
    const dominant = Math.max(...rgb)
    assert(dominant > 225 && rgb.filter((c) => c > 30).length === 1, String([...rgb]))
    colors += 'RGB'[rgb.indexOf(dominant)]
  }
  return colors
}

async function scene(t: TestContext) {
  const { dir, path } = await fixture(t)
  const base = join(dir, 'blue.mp4')
  ff('-f', 'lavfi', '-i', 'color=blue:s=96x64:r=30:d=2', '-c:v', 'libx264', base)
  const [background, sticker] = await Promise.all([probe(base), probe(path)])
  return { dir, sticker, project: { ...blank(), assets: [background, sticker], sequence: [background.id] } }
}

test('transparent GIF stickers loop on the original clock through a split and selection export', async (t) => {
  const { dir, sticker, project: p } = await scene(t)
  assert.deepEqual(
    [sticker.gif, sticker.gifFrameTimes, sticker.duration, sticker.fps],
    [true, [0, 0.2], 0.5, 4],
  )
  const op = newSticker(checkProject(p), sticker, 0.1, 1.9)
  op.layer.scale = 100
  op.mediaOffset = 5.1
  p.operations = splitLayer(checkProject(p), op, sticker, 1.3)
  const timeline = checkProject(p)
  assert.equal(timeline.overlays?.at(-1)?.end, 1.9)
  const expected = Array.from({ length: 60 }, (_, n) =>
    n < 3 || n >= 57 ? 'B' : n % 15 < 6 ? 'R' : 'G',
  ).join('')
  for (const selection of [undefined, [0.5, 1.5] as [number, number]]) {
    const out = join(dir, selection ? 'part.mp4' : 'all.mp4')
    await render(p, timeline, out, size, {}, () => {}, AbortSignal.timeout(20000), { selection })
    const visible = selection ? expected.slice(15, 45) : expected
    assert.equal(strip(out, 16), 'B'.repeat(visible.length))
    assert.equal(strip(out, 72), visible)
  }
})

test('restarting a paused export preserves GIF sticker playback across cycles', async (t) => {
  const { dir, sticker, project } = await scene(t)
  for (const asset of project.assets) asset.fingerprint = await mediaFingerprint(asset.path)
  const op = newSticker(checkProject(project), sticker, 0, 2)
  op.layer.scale = 100
  project.operations = [op]
  const out = join(dir, 'resumed.mp4')
  const launch = () => new ExportQueue(() => {}, join(dir, 'queue'))
  let queue = launch()
  try {
    await queue.ready
    const id = await queue.enqueue(
      { project, mode: 'movie', quality: 720, platform: 'current', frames: {} },
      out,
    )
    await queue.shutdown()
    queue = launch()
    await queue.ready
    assert.equal(queue.list()[0].status, 'paused')
    await queue.action('resume', id)
    const signal = AbortSignal.timeout(30000)
    while (['running', 'waiting'].includes(queue.list()[0].status)) await delay(10, undefined, { signal })
    const [item] = queue.list()
    assert.equal(item.status, 'done', item.error)
    assert.equal(strip(out, 810), ('R'.repeat(6) + 'G'.repeat(9)).repeat(4))
    assert.equal(strip(out, 200), 'B'.repeat(60))
  } finally {
    await queue.shutdown()
  }
})

test('PNG stickers can stay on screen beyond their five-second main-track duration', async (t) => {
  const { dir } = await fixture(t)
  const asset = async (name: string, color: string) => {
    const file = join(dir, name)
    ff('-f', 'lavfi', '-i', 'color=' + color + ':s=96x64', '-frames:v', '1', file)
    return probe(file)
  }
  const base = await asset('blue.png', 'blue')
  const image = await asset('red.png', 'red')
  const p = { ...blank(), assets: [base, image], sequence: [base.id, base.id] }
  const op = newSticker(checkProject(p), image, 0, 9)
  op.layer.scale = 100
  p.operations = [op]
  const out = join(dir, 'long.mp4')
  await render(p, checkProject(p), out, size, {}, () => {}, AbortSignal.timeout(20000))
  assert.equal(strip(out, 72), 'R'.repeat(270) + 'B'.repeat(30))
})

test('GIF project reopens with original timing and a separately scoped image URL', async (t) => {
  const { dir, path } = await fixture(t)
  const registry = new AssetRegistry(join(dir, 'cache'), () => {})
  const signal = AbortSignal.timeout(20000)
  try {
    assert(validMedia(path))
    const [asset] = await registry.ingest([path], signal)
    const request = new Request('cutmedia://local/gif-' + asset.id)
    const response = await mediaResponse(request, registry.paths)
    assert.equal(response.headers.get('content-type'), 'image/gif')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(path))
    const proxy = registry.paths.get(asset.id)!
    assert.notEqual(proxy, path)
    assert.equal((await probe(proxy)).duration, 0.5)
    const p = { ...blank(), assets: [asset], sequence: [asset.id, asset.id] }
    p.operations = [newSticker(checkProject(p), asset, 0)]
    const project = join(dir, 'demo.cutflow')
    await writeFile(project, serialize(p))
    registry.discard([asset])
    assert.equal((await mediaResponse(request, registry.paths)).status, 404)
    const reopened = (await openProject(project, registry, async () => null, signal))!.project
    assert.deepEqual(reopened.assets[0].gifFrameTimes, [0, 0.2])
    assert.equal(checkProject(reopened).overlays?.[0].end, 1)
  } finally {
    await registry.shutdown()
  }
})

test('GIF import rejects mislabeled files and excessive frame, byte and pixel counts', async (t) => {
  const { dir, path } = await fixture(t)
  await assert.rejects(checkGifHeader(path, maxGifBytes + 1), /32 MiB/)
  const bad = join(dir, 'wrong.gif')
  await writeFile(bad, 'wrong image type')
  await assert.rejects(probe(bad), /扩展名/)
  const bytes = await readFile(path)
  bytes.writeUInt16LE(65535, 6)
  await writeFile(bad, bytes)
  await assert.rejects(probe(bad), /尺寸/)
  const stream = { codec_name: 'gif', codec_type: 'video', width: 1024, height: 1024 }
  const packets = Array.from({ length: 1201 }, (_, i) => ({ pts_time: String(i / 10), duration_time: '0.1' }))
  assert.throws(() => gifTiming(stream, packets.slice(0, 129)), /总像素/)
  assert.throws(() => gifTiming({ ...stream, height: 8 }, packets), /帧数/)
})
