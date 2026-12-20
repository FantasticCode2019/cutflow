import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { QualityReport } from '../src/core/quality'
import { QualityDesk } from '../src/desktop/qualityDesk'
import type { scanQuality } from '../src/desktop/qualityScan'

const clean: QualityReport = { duration: 5, hasAudio: true, issues: [] }
const findings: QualityReport = {
  ...clean,
  issues: [
    { kind: 'black', start: 0, end: 1 },
    { kind: 'silence', start: 2, end: 5 },
  ],
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'Cutflow 成片复核-'))
  const marks = join(dir, 'marks')
  const files = ['片头.mp4', '片中.mp4', '片尾.mp4'].map((name) => join(dir, name))
  for (const file of files) await writeFile(file, 'initial')
  const desks: QualityDesk[] = []
  const open = (scan: typeof scanQuality = async () => findings) => {
    const desk = new QualityDesk(marks, scan)
    desks.push(desk)
    return desk
  }
  t.after(async () => {
    await Promise.all(desks.map((d) => d.shutdown()))
    await rm(dir, { recursive: true, force: true })
  })
  return { files, marks, open }
}

async function wait(
  desk: QualityDesk,
  ready = () => desk.list().every((r) => r.status !== 'waiting' && r.status !== 'running'),
) {
  const deadline = Date.now() + 5000
  while (!ready()) {
    assert.ok(Date.now() < deadline, JSON.stringify(desk.list()))
    await delay(5)
  }
  return desk.list()
}

test('quality queue runs one file at a time, cancels waiting and running scans, and keeps working after cancellation', async (t) => {
  const {
    files: [a, b, c],
    open,
  } = await fixture(t)
  const visited: string[] = []
  const desk = open(async (file, signal, progress) => {
    visited.push(file)
    progress?.(0.5)
    progress?.(0.1)
    progress?.(NaN)
    if (visited.length === 1) await delay(10_000, undefined, { signal })
    return clean
  })
  const [first, second, third] = desk.add([a, a, b, c, 'relative.mp4', a + '.txt'])!
  assert.equal(desk.list().length, 3)
  await wait(desk, () => desk.list().some((r) => r.progress === 0.5))
  assert.deepEqual(visited, [a])
  assert.equal(await desk.preview(first), undefined)
  await assert.rejects(desk.detail(first))
  assert.throws(() => desk.action('remove', first))
  desk.action('cancel', second)
  desk.action('cancel', first)
  const result = await wait(desk)
  assert.deepEqual(visited, [a, c])
  for (const id of [first, second]) assert.equal(result.find((r) => r.id === id)?.status, 'cancelled')
  assert.equal(result.find((r) => r.id === third)?.status, 'done')
  desk.action('retry', second)
  await wait(desk)
  assert.deepEqual(visited, [a, c, b])
  assert.equal(await desk.preview(second), undefined)
  assert.equal(await desk.preview(third), c)
  desk.action('clear')
  assert.deepEqual(desk.list(), [])
  assert.equal(await desk.preview(third), undefined)
})

test('concurrent confirmations persist by movie version and exact interval, without retaining a movie path', async (t) => {
  const {
    files: [a, b],
    marks,
    open,
  } = await fixture(t)
  const initial = open()
  const [first] = initial.add([a])!
  await wait(initial)
  assert.equal(initial.list()[0].pending, 2)
  await Promise.all([initial.mark(first, 0, true), initial.mark(first, 1, true)])
  assert.equal(initial.list()[0].review, false)
  await initial.shutdown()
  const [file] = await readdir(marks)
  const data = await readFile(join(marks, file), 'utf8')
  assert.ok(!data.includes(a) && !data.includes(first))
  const reopened = open()
  const [same, other] = reopened.add([a, b])!
  await wait(reopened)
  assert.equal(reopened.list().find((row) => row.id === same)?.review, false)
  assert.equal(reopened.list().find((row) => row.id === other)?.pending, 2)
  await reopened.mark(same, 1, false)
  assert.equal(reopened.list().find((row) => row.id === same)?.pending, 1)
  await reopened.shutdown()
  const third = open()
  const [restored] = third.add([a])!
  await wait(third)
  const { report } = await third.detail(restored)
  assert.ok(report.issues[0].intentional && !report.issues[1].intentional)
  await third.shutdown()
  const changed = open(async () => ({ ...clean, issues: [{ kind: 'black', start: 0, end: 0.9 }] }))
  changed.add([a])
  assert.equal((await wait(changed))[0].pending, 1)
})

test('only black and silence can be confirmed, and truncation still requires manual review', async (t) => {
  const {
    files: [a, b],
    open,
  } = await fixture(t)
  const desk = open(async (file) =>
    file === a
      ? {
          ...clean,
          issues: [
            { kind: 'freeze', start: 0, end: 3 },
            { kind: 'peak', start: 4, end: 4.1, peakDb: -0.2 },
          ],
        }
      : { ...findings, truncated: true },
  )
  const [regular, truncated] = desk.add([a, b])!
  await wait(desk)
  for (const index of [0, 1, 2, -1, 0.5]) await assert.rejects(desk.mark(regular, index, true))
  await desk.mark(truncated, 0, true)
  await desk.mark(truncated, 1, true)
  assert.equal(desk.list().find((r) => r.id === truncated)?.pending, 0)
  assert.ok(desk.list().every((r) => r.review))
})

test('replacing a reviewed file invalidates preview and confirmations; a new scan does not inherit old marks', async (t) => {
  const {
    files: [a],
    open,
  } = await fixture(t)
  const desk = open()
  const [id] = desk.add([a])!
  await wait(desk)
  assert.equal(await desk.preview(id), a)
  assert.equal(await desk.preview(a), undefined)
  const { url } = await desk.detail(id)
  assert.equal(url, 'cutmedia://local/qc-' + id)
  await desk.mark(id, 0, true)
  await desk.mark(id, 1, true)
  assert.equal(desk.list()[0].review, false)
  await writeFile(a, 'replaced by another movie')
  assert.equal(await desk.preview(id), undefined)
  assert.equal(desk.list()[0].status, 'failed')
  assert.equal(desk.list()[0].review, true)
  await assert.rejects(desk.detail(id), /变更/)
  await assert.rejects(desk.mark(id, 1, true), /变更/)
  const [next] = desk.add([a])!
  assert.notEqual(next, id)
  const rows = await wait(desk)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].pending, 2)
  await assert.rejects(desk.detail(id))
  assert.equal(await desk.preview(next), a)
  desk.action('remove', next)
  assert.equal(await desk.preview(next), undefined)
})

test('a movie changed during a scan fails independently, and retry uses a fresh snapshot', async (t) => {
  const {
    files: [a, b, c],
    open,
  } = await fixture(t)
  let first = true
  const desk = open(async (file) => {
    if (file === a && first) {
      first = false
      await writeFile(a, 'different length')
    }
    if (file === b) throw Error('解码失败')
    return clean
  })
  const [changed, failed, good] = desk.add([a, b, c])!
  const rows = await wait(desk)
  assert.equal(rows.find((r) => r.id === changed)?.status, 'failed')
  assert.match(rows.find((r) => r.id === failed)?.error ?? '', /解码失败/)
  assert.ok(rows.filter((r) => r.id !== good).every((r) => r.review))
  assert.equal(await desk.preview(good), c)
  assert.equal(await desk.preview(changed), undefined)
  desk.action('retry', changed)
  const retried = (await wait(desk)).find((r) => r.path === a)!
  assert.equal(retried.status, 'done')
  assert.equal(retried.review, false)
  assert.equal(await desk.preview(retried.id), a)
})

test('shutdown waits for active scan cancellation and does not start another file', async (t) => {
  const { files, open } = await fixture(t)
  const visited: string[] = []
  const desk = open(async (file, signal) => {
    visited.push(file)
    await delay(10_000, undefined, { signal })
    return clean
  })
  const [first] = desk.add(files)!
  await wait(desk, () => !!visited.length)
  await desk.shutdown()
  assert.deepEqual(visited, [files[0]])
  assert.equal(desk.list().find((r) => r.id === first)?.status, 'cancelled')
  assert.equal(desk.add([files[0]]), undefined)
})
