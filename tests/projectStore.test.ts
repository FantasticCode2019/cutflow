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

import { priorSteps, restoreSteps } from '../src/core/history'
import { projectText } from '../src/desktop/projectStore'
import { sample } from '../src/core/document'

test('undo survives reopening with new session IDs, bounded history and no duplicate previews', () => {
  const asset = {
    id: 'old',
    name: 'v',
    path: 'v.mp4',
    kind: 'video' as const,
    url: 'preview://secret',
    duration: 25,
    width: 640,
    height: 360,
    fps: 30,
    hasAudio: true,
  }
  const p = sample([asset])
  const history = Array.from({ length: 15 }, (_, revision) => ({
    action: '编辑 ' + revision,
    project: { ...p, revision },
  }))
  const current = history.at(-1)!.project
  const text = projectText(current, priorSteps(history))
  assert.ok(!text.includes('preview://secret'))
  const doc = JSON.parse(text)
  assert.equal(doc.undo.length, 10)
  const loaded = { ...current, assets: [{ ...asset, id: 'new' }], sequence: ['new'] }
  const entries = restoreSteps(doc.undo, loaded, new Map([['old', 'new']]))
  assert.equal(entries.length, 10)
  assert.deepEqual(entries[0].project.sequence, ['new'])
  assert.equal(entries[0].action, '编辑 4')
  assert.equal(entries.at(-1)?.project.revision, 13)
  assert.equal(entries[0].project.assets[0], loaded.assets[0])
  const bad = JSON.parse(text).undo
  bad[5].edit.sequence = ['missing']
  assert.equal(restoreSteps(bad, loaded, new Map([['old', 'new']])).length, 4)
  assert.deepEqual(restoreSteps(undefined, loaded, new Map()), [])
})
