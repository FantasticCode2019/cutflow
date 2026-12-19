import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DesktopJobs } from '../src/desktop/jobs'

function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}

test('superseded work cannot report progress or clear a newer owner', async () => {
  const progress: unknown[] = []
  const jobs = new DesktopJobs((key, value) => progress.push([key, value]))
  const first = gate(),
    second = gate()
  const old = jobs.run('proof', async (signal, send) => {
    send('proof-progress', 0.2)
    await first.wait
    assert(signal.aborted)
    send('proof-progress', 1)
    return 'stale'
  })
  let late!: () => void
  const next = jobs.run('proof', async (_, send) => {
    late = () => send('proof-progress', 1)
    await second.wait
    send('proof-progress', 0.9)
    return 'current'
  })
  first.release()
  await assert.rejects(old, { name: 'AbortError' })
  assert(jobs.has('proof'))
  second.release()
  assert.equal(await next, 'current')
  late()
  assert(!jobs.has('proof'))
  assert.deepEqual(progress, [
    ['proof-progress', 0.2],
    ['proof-progress', 0.9],
  ])
})

test('cancel is per channel, shutdown cancels remaining work and refuses new requests', async () => {
  const jobs = new DesktopJobs(() => assert.fail('late progress'))
  const work = gate()
  const proof = jobs.run('proof', async (_, send) => {
    await work.wait
    send('proof-progress', 1)
  })
  let exportSignal!: AbortSignal
  const movie = jobs.run('export', async (signal, send) => {
    exportSignal = signal
    await work.wait
    send('progress', 1)
  })
  jobs.cancel('proof')
  assert(!exportSignal.aborted)
  jobs.close()
  assert(exportSignal.aborted)
  work.release()
  await Promise.all([proof, movie].map((result) => assert.rejects(result, { name: 'AbortError' })))
  await assert.rejects(
    jobs.run('export', async () => assert.fail()),
    /退出/,
  )
})
