import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { capture, shutdownChildren, waitForClose } from '../src/desktop/childProcesses'
import { run } from '../src/desktop/media/runtime'

const idle = ['-e', "process.stdout.write('ready'); setTimeout(()=>{}, 15000)"]
const options = () => ({ signal: new AbortController().signal, timeout: 10_000 })

test('a cancelled Node command reports the original reason only after closing stdio', async (t) => {
  const child = spawn(process.execPath, idle, { windowsHide: true })
  const controller = new AbortController()
  const result = waitForClose(child, controller.signal)
  t.after(shutdownChildren)
  let closed = false
  child.once('close', () => {
    closed = true
  })
  await once(child.stdout, 'data')
  const reason = new Error('stop this attempt')
  controller.abort(reason)
  await assert.rejects(result, (error) => error === reason)
  assert(closed)
})

test('spawn and execFile failures wait for close and retain ENOENT diagnostics', async (t) => {
  const missing = join(tmpdir(), 'no-cutflow-tool-' + crypto.randomUUID())
  const child = spawn(missing, [], { windowsHide: true })
  const events: string[] = []
  child.on('error', () => events.push('error'))
  child.on('close', () => events.push('close'))
  await assert.rejects(waitForClose(child), { code: 'ENOENT' })
  assert.deepEqual(events, ['error', 'close'])
  await assert.rejects(capture(missing, [], options()), { code: 'ENOENT' })
  const saved = process.env.CUTFLOW_FFPROBE
  t.after(() => {
    if (saved === undefined) delete process.env.CUTFLOW_FFPROBE
    else process.env.CUTFLOW_FFPROBE = saved
  })
  process.env.CUTFLOW_FFPROBE = missing
  await assert.rejects(run('ffprobe', []), /找不到 ffprobe/)
})

test('bounded commands retain binary output, maxBuffer, timeout and cancellation', async () => {
  const { stdout, stderr } = await capture(
    process.execPath,
    ['-e', "process.stdout.write(Buffer.from([0, 254, 255]));process.stderr.write('done')"],
    options(),
  )
  assert.deepEqual(stdout, Buffer.from([0, 254, 255]))
  assert.equal(stderr.toString(), 'done')
  await assert.rejects(
    capture(process.execPath, ['-e', "process.stdout.write('abcdef')"], { ...options(), maxBuffer: 3 }),
    { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' },
  )
  await assert.rejects(capture(process.execPath, idle, { ...options(), timeout: 20 }), { killed: true })
  const controller = new AbortController()
  const pending = capture(process.execPath, idle, { ...options(), signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(capture(process.execPath, idle, { ...options(), signal: controller.signal }), {
    name: 'AbortError',
  })
})

test('shutdown drains detached probes and buffered children without cancelling later work', async (t) => {
  t.after(shutdownChildren)
  const child = spawn(process.execPath, idle, { windowsHide: true })
  let closed = false
  child.once('close', () => {
    closed = true
  })
  const probe = waitForClose(child)
  const captureResult = assert.rejects(capture(process.execPath, idle, options()), { name: 'AbortError' })
  await once(child.stdout, 'data')
  assert.equal(await Promise.race([probe, Promise.resolve('early fallback')]), 'early fallback')
  assert(!closed)
  await Promise.all([shutdownChildren(), shutdownChildren()])
  assert(closed)
  await assert.rejects(probe, { name: 'AbortError' })
  await captureResult
  const next = await capture(process.execPath, ['-e', "process.stdout.write('ok')"], options())
  assert.equal(next.stdout.toString(), 'ok')
})
