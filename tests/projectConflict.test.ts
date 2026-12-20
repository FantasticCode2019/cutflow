import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank } from '../src/core/document'
import { CliError, Outputs, stamp } from '../src/cli/io'
import { load } from '../src/cli/projects'
import { compareProjectFile, projectText, saveProjectFile } from '../src/desktop/projectStore'
import { fileVersion, ProjectConflict, rollbackOutput } from '../src/desktop/projectWrites'
import { checkReply, checkRequest } from '../src/desktop/ipc/validation'

const signal = new AbortController().signal
const conflict = (error: unknown) =>
  error instanceof CliError && error.code === 'CONFLICT' && error.exit === 3
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'cutflow-并发写入-'))
  const file = join(root, 'test.cutflow')
  const p = { ...blank(), name: '初剪', revision: 3 }
  const outputs = new Outputs(signal)
  t.after(async () => {
    await outputs.clean()
    await rm(root, { recursive: true, force: true })
  })
  return { root, file, p, outputs }
}

test('desktop and CLI use the same baseline, including changes at the same revision', async (t) => {
  const { root, file, p, outputs } = await fixture(t)
  const origin = await saveProjectFile(file, p, [])
  assert.equal(await stamp(file), origin.version)
  await outputs.write(file, projectText({ ...p, name: '终剪', fps: 24 }), origin.version)
  await outputs.commit()
  await assert.rejects(saveProjectFile(file, { ...p, name: '旧窗口' }, [], origin), ProjectConflict)
  const comparison = await compareProjectFile(file, p, origin)
  assert.match(comparison.detail, /当前窗口 · 初剪/)
  assert.match(comparison.detail, /磁盘文件 · 终剪 · 版本 3 · 24 fps/)
  assert.equal(comparison.version, await fileVersion(file))
  assert.deepEqual(await readdir(root).then((files) => files.filter((f) => !f.startsWith('.cutflow-cli-'))), [
    'test.cutflow',
  ])
})

test('a desktop undo or lock-only save advances the disk revision, rejecting a prepared CLI edit', async (t) => {
  const { file, p, outputs } = await fixture(t)
  const first = await saveProjectFile(file, p, [])
  await outputs.write(file, projectText({ ...p, name: '自动剪辑' }), first.version)
  const next = await saveProjectFile(file, { ...p, revision: 1 }, [], first)
  assert.equal(next.revision, 4)
  const locked = await saveProjectFile(file, { ...p, trackLocks: ['video'] }, [], next)
  assert.equal(locked.revision, 5)
  await assert.rejects(outputs.commit(), conflict)
  await assert.rejects(load(file, signal, 3), /预期 3，磁盘为 5/)
  const loaded = await load(file, signal, 5)
  assert.deepEqual(loaded.project.trackLocks, ['video'])
  assert.equal(loaded.version, locked.version)
})

test('comparison separates modified instructions from rows added on either side', async (t) => {
  const { file, p } = await fixture(t)
  const cut = { kind: 'cut' as const, start: 0, end: 1, status: 'applied' as const }
  await writeFile(
    file,
    projectText({
      ...p,
      operations: [
        { ...cut, id: 'same', end: 2 },
        { ...cut, id: 'disk' },
      ],
    }),
  )
  const comparison = await compareProjectFile(file, {
    ...p,
    operations: [
      { ...cut, id: 'same' },
      { ...cut, id: 'desktop' },
    ],
  })
  assert.match(comparison.detail, /仅当前窗口有 1 条指令，磁盘独有 1 条，另有 1 条同编号指令内容不同/)
})

test('rollback also respects an active writer or a later save on a newly created project', async (t) => {
  const { file, p } = await fixture(t)
  const first = await saveProjectFile(file, p, [])
  await writeFile(file + '.cli.lock', 'busy')
  await assert.rejects(rollbackOutput(file, first.version), /写入锁/)
  await unlink(file + '.cli.lock')
  const second = await saveProjectFile(file, p, [], first)
  await rollbackOutput(file, first.version)
  assert.equal(await fileVersion(file), second.version)
})

test('simultaneous callers publish only one project and leave no stale temporary files', async (t) => {
  const { root, file, p, outputs } = await fixture(t)
  const first = await saveProjectFile(file, p, [])
  await outputs.write(file, projectText({ ...p, name: 'CLI', revision: 4 }), first.version)
  const results = await Promise.allSettled([
    outputs.commit(),
    saveProjectFile(file, { ...p, name: '桌面' }, [], first),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  for (const r of results)
    if (r.status === 'rejected') assert(r.reason instanceof ProjectConflict || conflict(r.reason))
  assert.equal(
    JSON.parse(await readFile(file, 'utf8')).name,
    results[0].status === 'fulfilled' ? 'CLI' : '桌面',
  )
  await outputs.clean()
  assert.deepEqual(await readdir(root), ['test.cutflow'])
})

test('a busy writer blocks even new files and another session cannot release its lock', async (t) => {
  const { root, file, p, outputs } = await fixture(t)
  const lock = file + '.cli.lock'
  await writeFile(lock, 'other')
  await assert.rejects(saveProjectFile(file, p, []), /写入锁/)
  await outputs.write(file, projectText(p))
  await assert.rejects(outputs.commit(), conflict)
  await outputs.clean()
  assert.deepEqual(await readdir(root), ['test.cutflow.cli.lock'])
  assert.equal(await readFile(lock, 'utf8'), 'other')
})

test('missing and unfamiliar destinations do not inherit overwrite rights from a draft or a copy', async (t) => {
  const { root, file, p } = await fixture(t)
  const original = await saveProjectFile(file, p, [])
  await assert.rejects(saveProjectFile(file, p, []), ProjectConflict)
  const copy = join(root, 'copy.cutflow')
  const other = await saveProjectFile(copy, { ...p, name: '副本' }, [], original)
  await assert.rejects(saveProjectFile(file, p, [], other), ProjectConflict)
  await unlink(file)
  await assert.rejects(saveProjectFile(file, p, [], original), ProjectConflict)
  assert.match((await compareProjectFile(file, p, original)).detail, /已移动或删除/)
  if (process.platform !== 'win32') {
    await symlink(copy, file)
    await assert.rejects(saveProjectFile(file, p, [], original), /链接/)
    assert.equal((await compareProjectFile(file, p, original)).version, undefined)
  }
  assert.equal(JSON.parse(await readFile(copy, 'utf8')).name, '副本')
})

test('bridge validates the baseline and both resolution paths', async (t) => {
  const { file, p } = await fixture(t)
  const origin = await saveProjectFile(file, p, [])
  const doc = { project: p, history: [], relinked: false, origin }
  checkRequest('save', [p, [], origin])
  checkRequest('save', [p, []])
  checkReply('save', { saved: origin })
  checkReply('open', doc)
  checkReply('save', { reload: doc })
  checkReply('save', null)
  assert.throws(() => checkRequest('save', [p, [], { ...origin, version: 0 }]))
  assert.throws(() => checkReply('save', { reload: { ...doc, origin: {} } }))
})
