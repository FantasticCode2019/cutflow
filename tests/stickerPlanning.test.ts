import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { stickerEntry } from '../src/core/stickerCatalog'
import { compile } from '../src/core/timeline'
import type { Asset, Project } from '../src/core/types'
import { plan } from '../src/desktop/intelligence'

const movie: Asset = {
  id: 'private-main',
  name: 'private.mp4',
  path: '/private/location.mp4',
  url: 'private-url',
  width: 1280,
  height: 720,
  fps: 30,
  duration: 10,
  kind: 'video',
  hasAudio: true,
}
const sticker: Asset = {
  ...movie,
  id: 'private-gif',
  fingerprint: stickerEntry('heart').fingerprint,
  name: 'heart.gif',
  path: '/private/resources/stickers/heart.gif',
  duration: 0.3,
  hasAudio: false,
  gif: true,
  imageUrl: 'private-image',
  poster: 'private-poster',
  visual: { tags: ['private-tag'], cells: [], palette: [] },
}
const art: Asset = {
  ...movie,
  id: 'private-art',
  name: '锦鲤图案.png',
  path: '/private/art.png',
  still: true,
  hasAudio: false,
}
const layer = { x: 50, y: 30, scale: 21, opacity: 90, rotation: 0, track: 1 }
const project: Project = {
  version: 1,
  revision: 3,
  name: 'private-project',
  ratio: '16:9',
  sequence: [movie.id],
  assets: [movie, sticker, { ...art, id: 'private-missing', offline: true }, art],
  mediaRoles: { [art.id]: 'sticker', 'private-missing': 'sticker' },
  trackLocks: ['layer-3'],
  operations: [
    { id: 'private-speed', kind: 'speed', status: 'applied', start: 0, end: 4, value: 2 },
    { id: 'private-cut', kind: 'cut', status: 'applied', start: 4, end: 6 },
    {
      id: 'private-placed',
      kind: 'overlay',
      status: 'applied',
      assetId: sticker.id,
      start: 1,
      end: 3,
      mediaOffset: 0.5,
      prompt: 'private-prompt',
      layer: {
        ...layer,
        sticker: true,
        keys: [
          { time: 0, x: 11, y: 17 },
          { time: 0.75, x: 43, y: 52, auto: true, easing: 'ease-out' },
          { time: 1.75, x: 16, y: 12 },
        ],
      },
    },
    {
      id: 'private-pending',
      kind: 'overlay',
      status: 'pending',
      assetId: sticker.id,
      start: 6,
      end: 8,
      layer: { ...layer, sticker: true },
    },
    {
      id: 'private-video',
      kind: 'overlay',
      status: 'applied',
      assetId: movie.id,
      start: 6,
      end: 8,
      layer: { ...layer, track: 2 },
    },
  ],
}
const timeline = compile(project)
const add = { kind: 'sticker', assetId: 'builtin:heart', start: 2, end: 5, x: 82, y: 18 }

function model(t: TestContext) {
  const saved = { ...process.env }
  t.after(() => {
    process.env = saved
  })
  process.env.CUTFLOW_LLM_MODEL = 'sticker-planner'
  process.env.CUTFLOW_LLM_URL = 'https://planning.invalid/v1'
  delete process.env.CUTFLOW_LLM_KEY
  let sent = ''
  let answer: unknown
  t.mock.method(globalThis, 'fetch', (url: URL, init: RequestInit) => {
    assert.equal(String(url), 'https://planning.invalid/v1/chat/completions')
    sent = String(init.body)
    return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] })
  })
  return {
    run(operations: unknown[], prompt = '第 2 到 5 秒右上角放一个跳动的爱心', extras = {}) {
      answer = { operations, ...extras }
      return plan(
        prompt,
        project,
        timeline,
        1,
        undefined,
        new AbortController().signal,
        false,
        undefined,
        'private-placed',
      )
    },
    messages() {
      assert.doesNotMatch(sent, /private-|private\/|\.gif|\.png|\.mp4|image_url/)
      const { model, messages } = JSON.parse(sent)
      assert.equal(model, 'sticker-planner')
      assert.equal(messages.length, 2)
      assert.match(messages[0].content, /"kind":"sticker"/)
      return JSON.parse(messages[1].content)
    },
  }
}

test('model plans a looping catalog sticker on the edited clock and sees only anonymous online sticker context', async (t) => {
  const m = model(t)
  const [op] = await m.run([add])
  assert.equal(op.status, 'pending')
  assert.equal(op.kind, 'overlay')
  assert.equal(op.assetId, 'builtin:heart')
  assert.deepEqual([op.start, op.end], [6, 9])
  assert.deepEqual(op.layer, { x: 82, y: 18, scale: 28, opacity: 100, rotation: 0, track: 1, sticker: true })
  const context = m.messages()
  assert.deepEqual(context.video, [{ assetId: 'video1', duration: 10, inSequence: true }])
  assert.doesNotMatch(JSON.stringify(context), /锦鲤图案/)
  assert.deepEqual(context.stickers[0], { assetId: 'builtin:heart', name: '心跳', gif: true })
  assert.deepEqual(context.stickers.slice(-2), [
    { assetId: 'sticker1', gif: true, builtin: 'builtin:heart' },
    { assetId: 'sticker2', gif: false },
  ])
  assert.deepEqual(context.placedStickers, [
    {
      target: 'placed1',
      assetId: 'sticker1',
      active: true,
      start: 0.5,
      end: 1.5,
      ...layer,
      keys: [{ time: 0.25, x: 43, y: 52, easing: 'ease-out' }],
    },
  ])
  assert.deepEqual(context.lockedTracks, [3])
  assert.deepEqual(context.occupiedLayers, [{ track: 2, start: 2, end: 4 }])
})

test('model sticker targets reuse the operation ID and translate relative keys over a split without committing', async (t) => {
  const m = model(t)
  const saved = structuredClone(project)
  const keys = [
    { time: 0, x: 16, y: 17, easing: 'ease-in' },
    { time: 0.9, x: 79, y: 53, rotation: 25 },
  ]
  const [op, extra] = await m.run(
    [
      { kind: 'sticker', target: 'placed1', assetId: 'sticker2', keys },
      { ...add, intro: '弹入' },
    ],
    '把这张贴纸换成锦鲤图案，从左上移到右边。再在第 2 到 5 秒右上角弹入爱心',
  )
  assert.deepEqual(m.messages().stickers.at(-1), { assetId: 'sticker2', gif: false, named: true })
  assert.equal(op.id, 'private-placed')
  assert.equal(op.status, 'pending')
  assert.equal(op.assetId, art.id)
  assert.equal(op.mediaOffset, 0.5)
  assert.deepEqual([op.start, op.end], [1, 3])
  assert.deepEqual(
    op.layer?.keys,
    keys.map((k) => ({ ...k, time: k.time + 0.5 })),
  )
  assert.equal(extra.layer?.keys?.length, 3)
  assert.equal(extra.layer?.keys?.[0].opacity, 0)
  assert.deepEqual(project, saved)
})

test('sticker replies cannot inject paths, real IDs, invalid transforms, locked tracks or unrelated edits', async (t) => {
  const m = model(t)
  for (const assetId of [
    'private-art',
    'private-missing',
    'video1',
    'sticker3',
    'placed1',
    'builtin:fake',
    '../heart.gif',
    '__proto__',
    null,
    1,
    ['sticker1'],
  ]) {
    await assert.rejects(m.run([{ ...add, assetId }]), /未知/)
  }
  for (const target of [
    'private-placed',
    'private-pending',
    'placed2',
    'sticker1',
    'builtin:heart',
    null,
    {},
  ]) {
    await assert.rejects(m.run([{ kind: 'sticker', target, x: 25 }]), /未知/)
  }
  for (const patch of [
    { id: 'fake' },
    { status: 'applied' },
    { path: '/private/image.gif' },
    { layer: {} },
    { track: 3 },
    { track: 2 },
    { end: 7 },
    { start: null },
    { x: 101 },
    { intro: 'fake' },
    { keys: [{ time: 4, x: 50, y: 50 }] },
    { keys: [{ time: 0, x: 50, y: 50, auto: true }] },
  ])
    await assert.rejects(m.run([{ ...add, ...patch }]))
  await assert.rejects(m.run([add], undefined, { source: '/private/path' }))
  await assert.rejects(m.run([add, { kind: 'cut', start: 1, end: 2 }]), /分开/)
  await assert.rejects(m.run([{ kind: 'overlay', start: 2, end: 3, assetId: 'sticker1' }]))
  await assert.rejects(
    m.run([{ kind: 'overlay', start: 2, end: 3, assetId: 'video1', layer: { sticker: true } }]),
  )
})
