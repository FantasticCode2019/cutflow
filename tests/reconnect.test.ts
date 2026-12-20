import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendEdit, openHistory, restoreEdit } from '../src/core/editorHistory'
import { blank, checkProject, serialize } from '../src/core/document'
import type { Asset, Project } from '../src/core/types'
import { reconnectHistory } from '../src/core/reconnect'
import { makeOffline } from '../src/desktop/offlineMedia'

const original: Asset = {
  id: 'source',
  name: 'a.mp4',
  path: '/before/a.mp4',
  fingerprint: 'c'.repeat(64),
  kind: 'video',
  width: 320,
  height: 180,
  fps: 30,
  duration: 6,
  hasAudio: true,
  url: 'cutmedia://local/source',
}
const offline = makeOffline(original)
const replacement = { ...original, id: 'restored', path: '/after/a.mp4' }
const project: Project = {
  ...blank(),
  assets: [offline],
  sequence: [offline.id, offline.id],
  mediaRoles: { [offline.id]: 'main' },
  ranges: [
    { in: 2, out: 3 },
    { in: 3, out: 5 },
  ],
  versions: [{ id: 'v1', name: '初版', ratio: '16:9', sequence: [offline.id], operations: [] }],
}
test('reconnect remaps all history, redo and version IDs without resetting trims or revision', () => {
  const start = openHistory(project, '打开')
  const renamed = appendEdit(start, { name: '新名称' }, '改名')
  const next = appendEdit(
    renamed,
    { operations: [{ id: 'cap', kind: 'caption', text: '字幕', status: 'applied', start: 0, end: 1 }] },
    '字幕',
  )
  const editing = restoreEdit(next, 1)!
  const snapshot = structuredClone(editing)
  const result = reconnectHistory(editing, offline.id, replacement)
  assert.equal(result.revision, editing.revision)
  assert.equal(result.edited.duration, 3)
  assert.equal(result.edited.clips[0].in, 2)
  for (const { project: p } of [...result.history, ...result.future]) {
    checkProject(p)
    assert.deepEqual(p.assets, [replacement])
    assert.deepEqual(p.versions![0].sequence, [replacement.id])
    assert.deepEqual(p.sequence, [replacement.id, replacement.id])
    assert.deepEqual(p.mediaRoles, { restored: 'main' })
    assert(!serialize(p).includes(offline.id))
  }
  assert.equal(restoreEdit(result, result.history.length)!.edited.captions[0].text, '字幕')
  assert.deepEqual(editing, snapshot)
})
test('failed reconnect or a stale ID never mutates the existing project', () => {
  const state = openHistory(project, '打开')
  const snapshot = structuredClone(state)
  for (const invalid of [
    offline,
    { ...replacement, duration: 3 },
    { ...replacement, fingerprint: 'd'.repeat(64) },
  ])
    assert.throws(() => reconnectHistory(state, offline.id, invalid), /离线/)
  assert.throws(() => reconnectHistory(state, 'previous', replacement), /离线/)
  assert.deepEqual(state, snapshot)
})
