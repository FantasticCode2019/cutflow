import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from '../src/core/document'
import { requests, messages, events, keys } from '../src/desktop/ipc/channels'
import { createClient } from '../src/desktop/ipc/client'
import { IpcRouter, notifications } from '../src/desktop/ipc/router'
import { checkRequest, checkReply } from '../src/desktop/ipc/validation'

type Main = Parameters<IpcRouter['connect']>[0]
const url = 'file:///cutflow/index.html'
function harness(wait?: Promise<void>) {
  const invoke = new Map<string, Parameters<Main['handle']>[1]>()
  const send = new Map<string, Parameters<Main['on']>[1]>()
  const ipc: Main = {
    handle: (channel, fn) => invoke.set(channel, fn),
    on: (channel, fn) => send.set(channel, fn),
  }
  const frame = { url }
  const calls: unknown[] = []
  const router = new IpcRouter()
  router.handle('drop', async (paths, count) => {
    calls.push([paths, count])
    if (wait) await wait
    return []
  })
  router.on('cancel', (key) => {
    calls.push(key)
  })
  router.on('discardImports', (ids) => calls.push(ids))
  router.on('retain', (ids) => {
    calls.push(ids)
  })
  for (const name of keys(requests))
    if (name !== 'drop')
      router.handle(name, () => {
        throw Error('unexpected call')
      })
  router.connect(ipc, url, () => frame)
  return { ipc, invoke, send, frame, calls, router }
}

test('registration rejects missing or duplicate channels before binding to Electron', () => {
  const { router, ipc, invoke, send, frame } = harness()
  const fresh = new IpcRouter()
  fresh.handle('settings', () => {})
  assert.throws(() => fresh.handle('settings', () => {}), /重复注册/)
  assert.throws(() => fresh.connect(ipc, url, () => frame), /缺少/)
  assert.throws(() => router.connect(ipc, url, () => frame), /重复绑定/)
  assert.equal(invoke.size, keys(requests).length)
  assert.equal(send.size, keys(messages).length)
})

test('requests and one-way messages both require the live main frame and exact page', async () => {
  const { invoke, send, frame, calls } = harness()
  for (const senderFrame of [null, { url }, frame]) {
    if (senderFrame === frame) frame.url += '?different'
    await assert.rejects(invoke.get('drop')!({ senderFrame }, ['movie.mp4'], 0), /来源/)
    send.get('retain')!({ senderFrame }, [])
    send.get('cancel')!({ senderFrame }, 'export')
  }
  assert.deepEqual(calls, [])
  frame.url = url
  const source = { senderFrame: frame }
  for (const args of [
    [['movie.mp4'], -1],
    [['movie.mp4'], 0, true],
    [['movie.mp4']],
    [new Array(2), 0],
    [[4], 1],
  ])
    await assert.rejects(invoke.get('drop')!(source, ...args), /参数/)
  send.get('retain')!(source, [null])
  send.get('cancel')!(source, 'other')
  assert.deepEqual(calls, [])
  send.get('cancel')!(source, 'proof')
  send.get('retain')!(source, ['id'])
  assert.deepEqual(calls, ['proof', ['id']])
})

test('preload exposes only declared methods, resolves dropped files and strips Electron events', async () => {
  const { invoke, send, frame, calls } = harness()
  const listeners = new Map<string, (event: unknown, value: unknown) => void>()
  const file = { name: 'clip.mov' } as File
  const api = createClient(
    {
      invoke: (key, ...args) => invoke.get(key)!({ senderFrame: frame }, ...args),
      send: (key, ...args) => send.get(key)!({ senderFrame: frame }, ...args),
      on: (key, fn) => listeners.set(key, fn),
      off: (key, fn) => {
        assert.equal(fn, listeners.get(key))
        listeners.delete(key)
      },
    },
    (value) => {
      assert.equal(value, file)
      return '/media/clip.mov'
    },
    true,
  )
  assert.deepEqual(
    Object.keys(api).sort(),
    ['appleSilicon', ...keys(requests), ...keys(messages), ...keys(events)].sort(),
  )
  await api.drop([file], 2)
  api.cancel('assistant')
  const off = api.onProgress((...args) => calls.push(args))
  const emit = notifications((name, value) => listeners.get(name)?.({ senderFrame: frame }, value))
  emit('progress', NaN)
  emit('progress', 1.01)
  emit('progress', 0.3)
  off()
  emit('progress', 1)
  assert.equal(listeners.size, 0)
  assert.deepEqual(calls, [[['/media/clip.mov'], 2], 'assistant', [0.3]])
})

test('request shapes, optional arguments and replies are checked at the IPC boundary', () => {
  const p = blank()
  checkRequest('proof', [p, {}])
  checkRequest('exportVideo', [p, 1080, {}, undefined, false, { codec: 'hevc', fps: 29.97, quality: 'high' }])
  checkReply('open', { project: p, history: [], relinked: false })
  checkReply('checkInstaller', null)
  assert.throws(() => checkRequest('proof', [p, {}, 'current', 720, [0, NaN]]))
  assert.throws(() => checkRequest('exportVideo', [p, 1080, {}, 'current', false, { codec: 'h264', fps: 0 }]))
  assert.throws(() => checkRequest('transcript', [p, 'other']))
  checkRequest('transcript', [p, 'en'])
  checkRequest('transcript', [p, 'en', { scope: 'output' }])
  checkRequest('transcript', [p, 'en', { scope: 'selection', start: 0, end: 1 }])
  assert.throws(() => checkRequest('transcript', [p, 'en', { scope: 'selection', start: 1, end: NaN }]))
  assert.throws(() => checkRequest('transcript', [p, 'en', { scope: 'full', start: 1, end: 2 }]))
  assert.throws(() => checkRequest('transcribe', ['not audio']))
  assert.throws(() => checkRequest('backup', ['key', p, [{}]]))
  assert.throws(() => checkRequest('queueAction', ['unexpected']))
  assert.throws(() => checkReply('open', { project: p, history: null, relinked: false }))
  assert.throws(() => checkReply('checkInstaller', true))
  assert.throws(() => checkReply('recent', [{ key: 'x', name: 'name', draft: 'false' }]))
  assert.throws(() => checkReply('exportQueue', [{ status: 'running' }]))
})

test('shutdown stops accepting messages and waits for all earlier invocations to settle', async () => {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const { invoke, send, frame, calls, router } = harness(wait)
  const source = { senderFrame: frame }
  const drop = () => invoke.get('drop')!(source, ['movie.mp4'], 0)
  const pending = drop()
  let finished = false
  const drained = router.shutdown().then(() => {
    finished = true
  })
  await assert.rejects(drop(), /来源/)
  send.get('retain')!(source, [])
  assert.equal(calls.length, 1)
  assert(!finished)
  release()
  assert.deepEqual(await pending, [])
  await drained
  assert(finished)
})
