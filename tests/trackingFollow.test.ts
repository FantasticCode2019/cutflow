import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { reframeRange } from '../src/core/reframe'
import { TrackingGapError, trackingRequest } from '../src/core/trackingFollow'
import type { Project } from '../src/core/types'
import { createIntelligence } from '../src/desktop/aiTasks'
import { followTracking } from '../src/ui/trackingFollow'

const project: Project = {
  ...blank(),
  assets: [
    {
      id: 'private-id',
      name: 'private-name',
      path: '/private-file',
      url: 'private-url',
      kind: 'video',
      duration: 150,
      width: 1920,
      height: 1080,
      fps: 30,
      hasAudio: true,
    },
  ],
  sequence: ['private-id', 'private-id'],
  ranges: [
    { in: 0, out: 5 },
    { in: 100, out: 120 },
  ],
  operations: [{ kind: 'speed', status: 'applied', id: 'rate', value: 2, start: 5, end: 25 }],
}
const clip = reframeRange(checkProject(project).clips[1], [8, 12])
const frames = Array.from({ length: 8 }, (_, i) => ({ id: i + 1 }))
const centers = frames.map(({ id }) => ({ id, x: 40, y: 70 }))
const signal = new AbortController().signal

test('tracking samples only selected source times and merges manual output-time corrections after speed changes', () => {
  const first = trackingRequest(project, clip, [], '  左侧人脸 ')
  assert.deepEqual(first.payload, { subject: '左侧人脸', frames })
  assert.equal(first.times[0], 106)
  assert(first.times.every((time) => time >= 106 && time < 114))
  const times = first.times.map((t) => (t - 106) / 2)
  const manual = { time: times[2] + 0.05, x: 34, y: 64 }
  const keys = [manual, { time: times[4], x: 70, y: 11, auto: true }]
  const before = structuredClone(keys)
  const next = trackingRequest(project, clip, keys, '左侧人脸').decode({ centers })
  assert.deepEqual(
    next,
    times.map((time, i) => (i === 2 ? manual : { time, x: 40, y: 70, auto: true })),
  )
  assert.deepEqual(keys, before)
  assert.deepEqual(trackingRequest(project, clip, next, '人脸').decode({ centers }), next)
  assert.throws(() => trackingRequest(project, clip, [{ ...manual, time: 4.1 }], '人脸'), /范围/)
  assert.throws(
    () =>
      trackingRequest(
        project,
        clip,
        times.map((time) => ({ ...manual, time })),
        '人脸',
      ),
    /手动/,
  )
  const dense = Array.from({ length: 64 }, (_, i) => ({ ...manual, time: i / 64 }))
  assert.throws(() => trackingRequest(project, clip, dense, '人脸'), /64/)
  assert.throws(() => trackingRequest(project, { ...clip, speed: 1 }, [], '人脸'))
  assert.throws(() => trackingRequest(project, clip, [], '多行\n目标'))
})

test('tracking projects letterboxing, motion and animated 9:16 framing at each sample on the output canvas', () => {
  const square = trackingRequest({ ...project, ratio: '1:1' }, clip, [], '人脸')
  const first = square.decode({ centers })[0]
  assert.equal(first.x, 40)
  assert.equal(first.y, 61.25)
  const push = trackingRequest(project, { ...clip, zoom: 1.5, motion: 1.5 }, [], '人脸')
  const moving = push.decode({ centers })
  assert.equal(moving[0].x, 35)
  assert.equal(moving[0].y, 80)
  assert(moving.at(-1)!.x < 29)
  assert(moving.at(-1)!.y > 94)

  const portrait = trackingRequest(
    { ...project, ratio: '9:16' },
    {
      ...clip,
      reframe: {
        x: 25,
        y: 50,
        keys: [
          { time: clip.in, x: 25, y: 50 },
          { time: clip.out, x: 75, y: 50 },
        ],
      },
    },
    [],
    '人脸',
  )
  const panned = portrait.decode({
    centers: frames.map(({ id }, i) => ({ id, x: 25 + (50 * (portrait.times[i] - clip.in)) / 8, y: 50 })),
  })
  assert(panned.every((k) => Math.abs(k.x - 50) < 1e-8 && k.y === 50))
  assert.throws(() => portrait.decode({ centers }), /超出成片/)
})

test('a lost, invalid or reordered tracking sample rejects the whole path even beside a manual key', () => {
  const manual = [{ time: 0, x: 50, y: 50 }]
  const request = trackingRequest(project, clip, manual, '脸')
  for (const first of [
    { id: 1, x: null, y: null },
    { id: 1, x: 0, y: null },
    { id: 1, x: 50, y: 110 },
    { id: 1, x: 50, y: 70, time: 10 },
    centers[1],
  ])
    assert.throws(() => request.decode({ centers: [first, ...centers.slice(1)] }))
  assert.throws(() => request.decode({ centers: centers.slice(1) }))
  assert.throws(() => request.decode({ centers: frames.map(({ id }) => ({ id, x: null, y: null })) }))
  assert.deepEqual(manual, [{ time: 0, x: 50, y: 50 }])
})

test('missing samples bracket uncertain spans, including both ends, on selection and output clocks', () => {
  const request = trackingRequest(project, clip, [], '物体')
  const times = request.times.map((t) => (t - clip.in) / clip.speed)
  const missing = (ids: number[]) =>
    centers.map((k) => (ids.includes(k.id) ? { id: k.id, x: null, y: null } : k))
  const ranges = [
    { start: 0, end: times[1], at: 0 },
    { start: times[2], end: times[5], at: times[3] },
    { start: times[6], end: 4, at: times[7] },
  ]
  assert.throws(
    () => request.decode({ centers: missing([1, 4, 5, 8]) }),
    (e) => {
      assert(e instanceof TrackingGapError)
      assert.deepEqual(e.ranges, ranges)
      assert.deepEqual(
        e.reviewRanges,
        ranges.map(({ start, end, at }) => ({ start: start + 8, end: end + 8, at: at + 8 })),
      )
      assert.match(e.message, /8\.000–.*12\.000 秒/)
      return true
    },
  )
  assert.throws(
    () => request.decode({ centers: missing(frames.map((k) => k.id)) }),
    (e) => {
      assert(e instanceof TrackingGapError)
      assert.deepEqual(e.ranges, [{ start: 0, end: 4, at: 0 }])
      return true
    },
  )
  assert.throws(
    () => request.decode({ centers: [...missing([1]), centers[0]] }),
    (e) => e instanceof Error && !(e instanceof TrackingGapError),
  )
  assert.equal(request.decode({ centers }).length, 8)
})

test('every tracking request confirms use of unmasked thumbnails and sends only subject and numbered JPEGs', async (t) => {
  const saved = { ...process.env }
  t.after(() => {
    process.env = saved
  })
  process.env.CUTFLOW_LLM_URL = 'https://tracking.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'tracking-fixture'
  const asks: string[] = []
  const ask = createIntelligence(async (name, detail) => {
    asks.push(name + detail)
    return asks.length > 1
  })
  const { payload } = trackingRequest(project, clip, [], '人脸')
  const input = { ...payload, images: frames.map(() => 'data:image/jpeg;base64,AAAA') }
  const fetch = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(String(url), 'https://tracking.invalid/v1/chat/completions')
    const body = JSON.parse(String(init.body))
    assert.equal(body.model, 'tracking-fixture')
    assert.deepEqual(body.messages[1].content, [
      { type: 'text', text: JSON.stringify(payload) },
      ...input.images.map((url) => ({ type: 'image_url', image_url: { url } })),
    ])
    return Response.json({ choices: [{ message: { content: JSON.stringify({ centers }) } }] })
  })
  for (const extra of [
    { assetId: 'private-id' },
    { batchId: crypto.randomUUID() },
    { frames: frames.map(({ id }) => ({ id, time: id * 2 })) },
    { images: [...input.images, input.images[0]], frames: [...frames, { id: 9 }] },
    { subject: '\n' },
  ])
    await assert.rejects(ask('tracking', { ...input, ...extra }, signal))
  assert.equal(asks.length, 0)
  await assert.rejects(ask('tracking', input, signal), /取消/)
  assert.equal(fetch.mock.callCount(), 0)
  await ask('tracking', input, signal)
  await ask('tracking', input, signal)
  assert.equal(asks.length, 3)
  assert(
    asks.every(
      (s) => s.includes('智能跟踪') && s.includes('8 张') && s.includes('未应用打码') && s.includes('人脸'),
    ),
  )
  assert.equal(fetch.mock.callCount(), 2)
})

test('tracking IPC uses only a registered asset ID and selected interval, discarding a late response after cancellation', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const controller = new AbortController()
  const cancellations: string[] = []
  let requests = 0
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      cutflow: {
        cancel: (task: string) => cancellations.push(task),
        intelligence: async (task: string, input: unknown) => {
          assert.equal(task, 'tracking')
          assert.deepEqual(input, { assetId: clip.assetId, from: 106, until: 114, subject: '商品' })
          if (++requests === 2) controller.abort()
          return { centers }
        },
      },
    },
  })
  const request = () => followTracking(project, clip, [], ' 商品 ', controller.signal)
  assert.equal((await request()).length, 8)
  controller.signal.throwIfAborted()
  await assert.rejects(request(), { name: 'AbortError' })
  await assert.rejects(request(), { name: 'AbortError' })
  assert.deepEqual(cancellations, ['intelligence'])
  assert.equal(requests, 2)
})
