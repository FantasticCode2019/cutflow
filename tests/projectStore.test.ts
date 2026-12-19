import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { blank } from '../src/core/document'
import { ProjectStore } from '../src/desktop/projectStore'

test('draft writes are ordered, survive restart and an explicit save retires the draft', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-recovery-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new ProjectStore(dir)
  const key = randomUUID()
  await assert.rejects(store.backup('../escape', blank()), /编号/)
  await Promise.all([
    store.backup(key, blank()),
    store.backup(key, { ...blank(), name: '剪辑甲', revision: 2 }),
  ])
  const restart = new ProjectStore(dir)
  const [draft] = await restart.list()
  assert.equal(draft.name, '剪辑甲')
  const path = (await restart.resolve(draft.key)).file
  assert.equal(JSON.parse(await readFile(path, 'utf8')).revision, 2)
  await Promise.all([restart.backup(key, blank()), restart.forget(key)])
  assert.deepEqual(await readdir(join(dir, 'drafts')), [])
})

test('recovery slots and recents are bounded, deduplicate and never open unlisted paths', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-recent-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new ProjectStore(dir)
  for (let i = 0; i < 14; i++) {
    await store.remember(join(dir, i + '.cutflow'))
    await store.backup(randomUUID(), blank())
  }
  const file = join(dir, '6.cutflow')
  await store.remember(file)
  const list = await store.list()
  assert.equal(list.filter((d) => d.draft).length, 10)
  assert.equal(list.filter((d) => !d.draft).length, 12)
  assert.equal(list.find((d) => !d.draft)?.key, file)
  assert.deepEqual(await store.resolve(file), { file, draft: false })
  await store.forget(file)
  await assert.rejects(store.resolve(file), /列表/)
  await assert.rejects(store.resolve(join(dir, 'other.cutflow')), /列表/)
})
