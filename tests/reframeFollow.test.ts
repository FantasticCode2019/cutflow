import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { blank, checkProject } from '../src/core/document'
import { reframeRequest } from '../src/core/reframeFollow'
import type { Asset } from '../src/core/types'
import { createIntelligence } from '../src/desktop/aiTasks'
import { binary, probe } from '../src/desktop/media'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { reframeImages, reframePayload } from '../src/desktop/reframeFollow'
import { followReframe } from '../src/ui/reframeFollow'

const asset: Asset = {
  kind: 'video',
  id: 'private-id',
  name: 'private-name',
  path: '/private-path',
  url: 'private-url',
  width: 640,
  height: 360,
  duration: 600,
  hasAudio: true,
  fps: 30,
}
const clip = checkProject({
  ...blank(),
  assets: [asset],
  sequence: [asset.id],
  ranges: [{ in: 101, out: 115 }],
}).clips[0]
const signal = new AbortController().signal
const response = (frames: { id: number }[]) => ({
  centers: frames.map(({ id }) => ({ id, x: id * 10, y: 47 })),
})

test('AI framing only exposes consecutive IDs and subject, validates every result and retains the exact file clock', () => {
  const { payload, times, decode } = reframeRequest(asset, clip, undefined, '  画面中的话筒  ')
  assert.deepEqual(payload, {
    subject: '画面中的话筒',
    frames: Array.from({ length: 8 }, (_, i) => ({ id: i + 1 })),
  })
  assert.equal(times[0], 101)
  assert(times.every((t, i) => t >= 101 && t < 115 && (!i || t > times[i - 1])))
  const raw = response(payload.frames)
  const result = decode(raw)
  assert.deepEqual(
    result.keys,
    times.map((time, i) => ({ time, x: (i + 1) * 10, y: 47, auto: true })),
  )
  const rest = raw.centers.slice(1)
  for (const first of [
    null,
    {},
    { id: 2, x: 5, y: 1 },
    { id: 1, x: -1, y: 50 },
    { id: 1, x: NaN, y: 45 },
    { id: 1, x: 30, y: 101 },
    { id: 1, x: '50', y: 50 },
    { id: 1, x: null, y: 20 },
    { id: 1, x: 30, y: 30, time: 5 },
    { id: 1, x: 4, y: 6, file: 'private' },
  ])
    assert.throws(() => decode({ centers: [first, ...rest] }))
  for (const invalid of [
    [],
    undefined,
    null,
    { centers: rest },
    { centers: raw.centers, more: [] },
    { centers: [...raw.centers].reverse() },
  ])
    assert.throws(() => decode(invalid))
  assert.deepEqual(decode({ centers: [{ id: 1, x: null, y: null }, ...rest] }).keys, result.keys!.slice(1))
  assert.throws(
    () => decode({ centers: payload.frames.map(({ id }) => ({ id, x: null, y: null })) }),
    /没有找到/,
  )
})

test('manual anchors and static adjustments outrank nearby suggestions without mutating the original', () => {
  const times = reframeRequest(asset, clip, undefined, '人物').times
  const fixed = { x: 25, y: 60 }
  const old = {
    ...fixed,
    keys: [
      { time: times[1] + 0.03, ...fixed },
      { time: times[2], x: 0, y: 100, auto: true },
      { time: times.at(-1)!, x: 82, y: 30 },
    ],
  }
  const original = structuredClone(old)
  const request = reframeRequest(asset, clip, old, '人物')
  const points = request.decode(response(request.payload.frames)).keys!
  assert.equal(points.length, 8)
  assert.deepEqual(points[1], old.keys[0])
  assert.deepEqual(points.at(-1), old.keys.at(-1))
  assert.equal(points[2].x, 30)
  assert.deepEqual(old, original)
  const next = reframeRequest(asset, clip, fixed, '商品')
  assert.deepEqual(next.decode(response(next.payload.frames)).keys![0], { ...fixed, time: clip.in })
  assert.throws(
    () => reframeRequest(asset, clip, { ...fixed, keys: [{ ...fixed, time: 0 }] }, '人物'),
    /超出/,
  )
  assert.throws(
    () =>
      reframeRequest(
        asset,
        clip,
        { ...fixed, keys: Array.from({ length: 64 }, (_, i) => ({ ...fixed, time: clip.in + i * 0.1 })) },
        '人物',
      ),
    /手动/,
  )
  for (const subject of [' ', 'x'.repeat(101), '\0', '多行\n文字'])
    assert.throws(() => reframeRequest(asset, clip, undefined, subject))
  for (const selected of [
    { ...clip, in: -1 },
    { ...clip, out: Infinity },
    { ...clip, assetId: 'other' },
    { ...clip, in: clip.out },
  ])
    assert.throws(() => reframeRequest(asset, selected, undefined, '人物'))
  assert.throws(() => reframeRequest({ ...asset, offline: true }, clip, undefined, '人物'))
})

test('desktop extracts JPEGs only from the registered source interval and rejects changed files or untrusted payloads', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cutflow-reframe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'private.mp4')
  // The selected interval is green. Both adjacent segments must remain private.
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=640x360:r=24:d=1[a];color=lime:s=640x360:r=24:d=2[b];color=blue:s=640x360:r=24:d=1[c];[a][b][c]concat=n=3:v=1:a=0',
    '-metadata',
    'title=private',
    '-c:v',
    'libx264',
    '-g',
    '120',
    path,
  ])
  const media = await probe(path)
  media.fingerprint = await mediaFingerprint(path)
  const assets = new Map([[media.id, media]])
  const scope = { assetId: media.id, from: 1, until: 3, subject: '商品' }
  const payload = await reframePayload(assets, scope, signal)
  assert.equal(payload.images.length, 5)
  const oneFrame = await reframePayload(assets, { ...scope, from: 26 / 24, until: 27 / 24 }, signal)
  assert.deepEqual(oneFrame.images, [payload.images[0]])
  assert(!JSON.stringify(payload).includes(media.id))
  for (const frame of payload.images) {
    assert(frame.startsWith('data:image/jpeg;base64,'))
    const bytes = Buffer.from(frame.split(',')[1], 'base64')
    assert(!bytes.includes('private'))
    const pixel = execFileSync(
      binary('ffmpeg'),
      [
        '-v',
        'error',
        '-f',
        'image2pipe',
        '-i',
        'pipe:0',
        '-vf',
        'scale=1:1',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { input: bytes },
    )
    assert(pixel[0] < 20 && pixel[1] > 225 && pixel[2] < 20, pixel.toString('hex'))
  }
  await assert.rejects(reframeImages(media, [2.999], signal, 3), /片段中缺少/)
  for (const extra of [
    { path },
    { assetId: 'unknown' },
    { from: 0, until: 42 },
    { from: 3 },
    { images: [] },
    { batchId: crypto.randomUUID() },
  ])
    await assert.rejects(reframePayload(assets, { ...scope, ...extra }, signal))
  await assert.rejects(reframeImages(media, [2, 1], signal))
  await assert.rejects(reframeImages(media, [2], AbortSignal.abort()), { name: 'AbortError' })
  media.fingerprint = 'different'
  await assert.rejects(reframePayload(assets, scope, signal), /变化/)
})

test('stills use a single visible image and GIFs use the source frame clock', async () => {
  for (const path of ['resources/stickers/star.png', 'resources/stickers/heart.gif']) {
    const media = await probe(path)
    media.fingerprint = await mediaFingerprint(path)
    const selected = { assetId: media.id, in: media.duration * 0.25, out: media.duration * 0.75 }
    const { times } = reframeRequest(media, selected, undefined, '主体')
    const images = await reframeImages(media, times, signal, selected.out)
    assert(images.every((img) => img.startsWith('data:image/jpeg;base64,')))
    if (media.still) assert.equal(images.length, 1)
    else assert(new Set(images).size > 1)
  }
})

test('each framing request requires confirmation, even next to an authorized scene batch', async (t) => {
  const saved = { ...process.env }
  t.after(() => {
    process.env = saved
  })
  process.env.CUTFLOW_LLM_URL = 'https://example.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'chosen'
  const asks: string[] = [],
    bodies: any[] = []
  const ask = createIntelligence(async (message, detail) => {
    asks.push(message + detail)
    return asks.length !== 2
  })
  t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    assert.equal(String(url), 'https://example.invalid/v1/chat/completions')
    bodies.push(JSON.parse(options.body as string))
    return Response.json({ choices: [{ message: { content: '{"centers":[{"id":1,"x":50,"y":50}]}' } }] })
  })
  const subject = '商品'
  const data = { subject, frames: [{ id: 1 }], images: ['data:image/jpeg;base64,AAAA'] }
  const batchId = crypto.randomUUID()
  await ask('scenes', { ...data, batchId, totalFrames: 8 }, signal)
  await assert.rejects(ask('reframe', { ...data, batchId }, signal))
  await assert.rejects(ask('reframe', data, signal), /取消/)
  assert.equal(bodies.length, 1)
  await ask('reframe', data, signal)
  await ask('reframe', data, signal)
  assert.equal(asks.length, 4)
  assert(
    asks
      .slice(1)
      .every(
        (s) => s.includes('竖版智能构图') && s.includes('1 张') && s.includes('打码') && s.includes('商品'),
      ),
  )
  assert.equal(bodies[1].model, 'chosen')
  assert.deepEqual(bodies[1].messages[1].content, [
    { type: 'text', text: JSON.stringify({ subject, frames: [{ id: 1 }] }) },
    { type: 'image_url', image_url: { url: data.images[0] } },
  ])
  for (const extra of [
    { path: 'forbidden' },
    { subject: '' },
    { frames: [{ id: 3 }] },
    { frames: [{ id: 1, time: 4 }] },
    { images: [] },
    { images: ['https://example.invalid/test'] },
    { images: Array(9).fill(data.images[0]) },
  ]) {
    await assert.rejects(ask('reframe', { ...data, ...extra }, signal))
  }
  await assert.rejects(ask('reframe', data, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(asks.length, 4)
  assert.equal(bodies.length, 3)
})

test('closing the editor cancels the framing task and discards a late reply', async (t) => {
  const controller = new AbortController()
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const cancellations: string[] = []
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      cutflow: {
        cancel(channel: string) {
          cancellations.push(channel)
        },
        intelligence: async (task: string, input: unknown) => {
          assert.equal(task, 'reframe')
          assert.deepEqual(input, { assetId: asset.id, from: clip.in, until: clip.out, subject: '商品' })
          controller.abort()
          return {}
        },
      },
    },
  })
  await assert.rejects(followReframe(asset, clip, undefined, '商品', controller.signal), {
    name: 'AbortError',
  })
  assert.deepEqual(cancellations, ['intelligence'])
})
