import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { openHistory, restoreEdit } from '../src/core/editorHistory'
import { priorSteps } from '../src/core/history'
import type { Project } from '../src/core/types'
import { AssetRegistry } from '../src/desktop/assetRegistry'
import { probe, render } from '../src/desktop/media'
import { openProject } from '../src/desktop/openProject'
import { checkSources, mediaFingerprint, type Relink } from '../src/desktop/projectMedia'
import { atomicWrite, projectText, ProjectStore } from '../src/desktop/projectStore'

const digest = async (file: string) =>
  createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex')
const signal = () => new AbortController().signal
const noRelink: Relink = async () => assert.fail('unexpected request to replace source media')
const cue = { id: 'line', start: 0.25, end: 0.75, text: '第一句' }

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'cutflow-safety-'))
  const registry = new AssetRegistry(join(dir, 'cache'), () => {})
  t.after(async () => {
    await registry.shutdown()
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const out = join(dir, '交付 01')
  await fs.mkdir(out)
  const source = join(dir, '原片.mp4')
  const movie = join(out, '成片.mp4')
  const file = join(out, '工程.cutflow')
  await fs.copyFile(resolve('samples/veo_sea.mp4'), source)
  await fs.copyFile(resolve('samples/real_city.mp4'), movie)
  const asset = await probe(source)
  asset.fingerprint = await mediaFingerprint(source)
  const original: Project = {
    ...blank(),
    name: '上次成功保存',
    assets: [asset],
    sequence: [asset.id],
    ranges: [{ in: 0.5, out: 1.5 }],
  }
  const project: Project = {
    ...original,
    revision: 1,
    transcript: [cue],
    operations: [{ ...cue, kind: 'caption', status: 'applied' }],
  }
  const steps = priorSteps([
    { project: original, action: '裁剪' },
    { project, action: '加字幕' },
  ])
  await atomicWrite(file, projectText(project, steps))
  const before = await Promise.all([source, movie, file].map(digest))
  async function verify(path = source) {
    assert.deepEqual(await Promise.all([path, movie, file].map(digest)), before)
    assert.deepEqual((await fs.readdir(out)).sort(), ['工程.cutflow', '成片.mp4'])
  }
  async function reopen(path = file, relink = noRelink) {
    const doc = await openProject(path, registry, relink, signal())
    assert(doc)
    assert.equal(doc.project.name, project.name)
    assert.deepEqual(doc.project.transcript, [cue])
    assert.deepEqual(doc.project.ranges, original.ranges)
    const state = openHistory(doc.project, '重开', doc.history)
    assert.equal(state.edited.duration, 1)
    assert.deepEqual(state.edited.captions, [cue])
    assert.equal(doc.history.length, 1)
    assert.equal(doc.history[0].action, '裁剪')
    const undo = restoreEdit(state, 0)
    assert(undo)
    assert.equal(undo.edited.clips[0].assetId, doc.project.assets[0].id)
    assert.deepEqual(undo.edited.captions, [])
    assert.deepEqual(restoreEdit(undo, 1)?.edited, state.edited)
    return doc
  }
  const exportMovie = () =>
    render(original, checkProject(original), movie, { width: 160, height: 90 }, {}, () => {}, signal())
  return { dir, out, source, movie, file, project, steps, registry, exportMovie, verify, reopen }
}

const mac = { skip: process.platform !== 'darwin' }
test('Mac read-only directory rejects save and export without damaging the earlier files', mac, async (t) => {
  if (process.getuid?.() === 0) return t.skip('root bypasses ordinary directory permissions')
  const { out, file, exportMovie, verify, reopen } = await fixture(t)
  await fs.chmod(out, 0o555)
  try {
    await assert.rejects(atomicWrite(file, projectText(blank())), { code: 'EACCES' })
    await assert.rejects(exportMovie(), { code: 'EACCES' })
    await verify()
    await reopen()
  } finally {
    await fs.chmod(out, 0o700)
  }
})

// A single test worker injects ENOSPC only for its own temporary paths.
// Restore built-in ESM bindings as soon as the failing operation returns.
test('disk full after a partial write preserves both manual save and autosave and allows retry', async (t) => {
  const { dir, file, project, steps, verify, reopen } = await fixture(t)
  const store = new ProjectStore(dir)
  const key = randomUUID()
  await store.backup(key, project, steps)
  const draft = (await store.resolve(key)).file
  const saved = await digest(draft)
  const write = fs.writeFile
  const error = Object.assign(Error('no space left on device'), { code: 'ENOSPC' })
  const mock = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof write>) => {
    const [path, data, options] = args
    if (typeof path !== 'string' || ![file, draft].some((f) => path.startsWith(f + '.')))
      return write(...args)
    assert.equal(typeof data, 'string')
    await write(path, String(data).slice(0, 32), options)
    throw error
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(atomicWrite(file, projectText(blank())), (e) => e === error)
    await assert.rejects(store.backup(key, blank()), (e) => e === error)
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
  await verify()
  assert.equal(await digest(draft), saved)
  assert.deepEqual(await fs.readdir(join(dir, 'drafts')), [key + '.cutflow'])
  await reopen()
  await reopen(draft)
  await store.backup(key, { ...project, name: '重试成功' }, steps)
  assert.equal((await store.list())[0].name, '重试成功')
})

test('disk full at final movie rename cleans the verified staging file and retains previous video', async (t) => {
  const { movie, exportMovie, verify, reopen } = await fixture(t)
  const rename = fs.rename
  const error = Object.assign(Error('no space left on device'), { code: 'ENOSPC' })
  const mock = t.mock.method(fs, 'rename', async (src: string, dest: string) => {
    if (dest !== movie) return rename(src, dest)
    assert.ok((await fs.stat(src)).size > 0)
    throw error
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(exportMovie(), (e) => e === error)
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
  await verify()
  await reopen()
})

test(
  'Mac SIGKILL between draft flush and rename leaves the last committed draft recoverable',
  mac,
  async (t) => {
    const { dir, project, steps, verify, reopen } = await fixture(t)
    const key = randomUUID()
    const store = new ProjectStore(dir)
    await store.backup(key, project, steps)
    const draft = (await store.resolve(key)).file
    const saved = await digest(draft)
    // Kill only a dedicated writer process, exactly at the commit boundary.
    const script = `
      import fs from 'node:fs/promises'
      import { syncBuiltinESMExports } from 'node:module'
      import { ProjectStore } from './src/desktop/projectStore.ts'
      import { blank } from './src/core/document.ts'
      const [dir, key, draft] = process.argv.slice(1)
      const rename = fs.rename
      fs.rename = (src, dest) => {
        if (dest === draft) process.kill(process.pid, 'SIGKILL')
        return rename(src, dest)
      }
      syncBuiltinESMExports()
      await new ProjectStore(dir).backup(key, blank())
    `
    const child = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', script, dir, key, draft],
      { timeout: 15000 },
    )
    assert.ifError(child.error)
    assert.equal(child.signal, 'SIGKILL', child.stderr.toString())
    assert.equal(await digest(draft), saved)
    const drafts = join(dir, 'drafts')
    const interrupted = (await fs.readdir(drafts)).filter((file) => file.endsWith('.tmp'))
    assert.equal(interrupted.length, 1)
    const pending = JSON.parse(await fs.readFile(join(drafts, interrupted[0]), 'utf8'))
    assert.equal(pending.name, blank().name)
    const restart = new ProjectStore(dir)
    assert.deepEqual(
      (await restart.list()).map((d) => d.key),
      [key],
    )
    if ((await fs.readdir(drafts)).includes(interrupted[0]))
      t.diagnostic('Unpublished draft ignored but still on disk')
    await reopen((await restart.resolve(key)).file)
    await verify()
  },
)

test('moving the source then substituting the same path and size requires the matching original', async (t) => {
  const { dir, source, project, file, verify, reopen } = await fixture(t)
  const moved = join(dir, '原片 新位置.mp4')
  await fs.rename(source, moved)
  await assert.rejects(checkSources(project), /素材已移动/)
  const replacement = await fs.readFile(moved)
  replacement[Math.floor(replacement.length / 2)] ^= 1
  await fs.writeFile(source, replacement)
  const replacementDigest = await digest(source)
  await assert.rejects(checkSources(project), /内容已变更/)
  await assert.rejects(
    reopen(file, async () => source),
    /不匹配/,
  )
  const doc = await reopen(file, async (path, changed, required) => {
    assert.deepEqual([path, changed, required], [source, true, true])
    return moved
  })
  assert(doc.relinked)
  assert.equal(doc.project.assets[0].path, moved)
  await checkSources(doc.project)
  await verify(moved)
  assert.equal(await digest(source), replacementDigest)
})

// Assemble historical on-disk shapes without the current serializer. v1 has
// no media fingerprint, v2 adds ranges, v3 a layer, v4 animated transforms.
for (const version of [1, 2, 3, 4]) {
  test(`v${version} restores source times, caption timing and undo with fresh media IDs`, async (t) => {
    const { dir, source, registry, verify } = await fixture(t)
    const path = join(dir, `旧版 v${version}.cutflow`)
    const id = 'archive-video'
    const base = {
      version: 1,
      name: '旧工程',
      ratio: '16:9',
      sequence: [id],
      ...(version > 1 && { ranges: [{ in: 1, out: 3 }] }),
      transcript: [cue],
    }
    const start = version === 1 ? 0 : 1
    const layer = {
      track: 1,
      x: 30,
      y: 30,
      scale: 50,
      rotation: 0,
      opacity: 100,
      ...(version === 4 && { keys: [{ time: 0, x: 40, y: 50, scale: 60, easing: 'ease-in' }] }),
    }
    const operations = [
      { ...cue, kind: 'caption', status: 'applied' },
      ...(version >= 3
        ? [{ id: 'pip', kind: 'overlay', assetId: id, start: 0.5, end: 1, layer, status: 'applied' }]
        : []),
    ]
    const edit = { ...base, revision: 1, operations }
    const archive = {
      ...base,
      version,
      revision: 2,
      assets: [{ id, path: source }],
      operations: [...operations, { id: 'trim', kind: 'cut', start: 0, end: 0.125, status: 'applied' }],
      undo: [{ action: '添加字幕', assetIds: [id], edit }],
    }
    await fs.writeFile(path, JSON.stringify(archive))
    const before = await digest(path)
    const doc = await openProject(path, registry, noRelink, signal())
    assert(doc)
    const [fresh] = doc.project.sequence
    assert.notEqual(fresh, id)
    assert.deepEqual(doc.project.transcript, [cue])
    const state = openHistory(doc.project, '重开', doc.history)
    assert.equal(doc.history.length, 1)
    assert.equal(doc.history[0].action, '添加字幕')
    assert.equal(state.edited.clips[0].in, start + 0.125)
    assert.equal(state.edited.clips.at(-1)?.out, version === 1 ? doc.project.assets[0].duration : 3)
    assert.deepEqual(state.edited.captions, [{ ...cue, start: 0.125, end: 0.625 }])
    const undo = restoreEdit(state, 0)
    assert(undo)
    assert.equal(undo.edited.clips[0].in, start)
    assert.deepEqual(undo.edited.captions, [cue])
    if (version >= 3) {
      for (const timeline of [state.edited, undo.edited]) {
        assert.equal(timeline.overlays?.[0].assetId, fresh)
        assert.deepEqual(timeline.overlays?.[0].layer, layer)
      }
    }
    assert.equal(await digest(path), before)
    await verify()
  })
}
