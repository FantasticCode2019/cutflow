import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank } from '../src/core/document'
import type { Asset } from '../src/core/types'
import { packageProject } from '../src/desktop/portable'
import { checkSources, mediaFingerprint } from '../src/desktop/projectMedia'

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'Cutflow 打包-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const parent = join(dir, 'out')
  await mkdir(parent)
  const assets: Asset[] = []
  for (const id of ['a', 'b']) {
    await mkdir(join(dir, id))
    const path = join(dir, id, '同名.MP4')
    // Identical fingerprint samples, different bytes outside the sampled ranges.
    const bytes = Buffer.alloc(2 * 1024 * 1024)
    bytes[128 * 1024] = id.charCodeAt(0)
    await writeFile(path, bytes)
    assets.push({
      id,
      path,
      name: basename(path),
      duration: 3,
      width: 320,
      height: 180,
      fps: 30,
      hasAudio: false,
      kind: 'video',
      url: 'cutmedia://local/' + id,
      fingerprint: await mediaFingerprint(path),
    })
  }
  const p = {
    ...blank(),
    name: '剪辑 / 最终版',
    sequence: ['a'],
    assets: [...assets, { ...assets[0], id: 'repeat', fingerprint: undefined }],
    versions: [{ id: 'old', name: '方案', sequence: ['b'], operations: [], ratio: '1:1' as const }],
  }
  return { dir, parent, p }
}

test('a moved package keeps every asset ID, relative paths and independent source bytes', async (t) => {
  const { dir, parent, p } = await fixture(t)
  const original = structuredClone(p)
  const progress: number[] = []
  const signal = AbortSignal.timeout(30_000)
  const project = await packageProject(p, parent, (n) => progress.push(n), signal)
  assert.ok(isAbsolute(project) && project.endsWith('.cutflow'))
  assert.deepEqual(p, original)
  assert.equal(progress[0], 0)
  assert.equal(progress.at(-1), 1)
  assert.ok(progress.some((n) => n > 0 && n < 1))
  assert.deepEqual(
    progress,
    [...progress].sort((a, b) => a - b),
  )
  const next = await packageProject(p, parent, () => {}, signal)
  assert.notEqual(dirname(project), dirname(next))
  const moved = join(dir, '另一个目录')
  await rename(dirname(project), moved)
  const text = await readFile(join(moved, basename(project)), 'utf8')
  assert.ok(!text.includes('cutmedia://'))
  const loaded = JSON.parse(text)
  assert.equal(loaded.name, p.name)
  assert.deepEqual(loaded.versions, p.versions)
  assert.deepEqual(loaded.sequence, p.sequence)
  assert.deepEqual(
    loaded.assets.map((a: Asset) => [a.id, a.path]),
    [
      ['a', 'media/0001.mp4'],
      ['b', 'media/0002.mp4'],
      ['repeat', 'media/0001.mp4'],
    ],
  )
  assert.deepEqual((await readdir(join(moved, 'media'))).sort(), ['0001.mp4', '0002.mp4'])
  for (const [i, asset] of loaded.assets.entries()) {
    asset.path = join(moved, asset.path)
    assert.equal(asset.fingerprint, await mediaFingerprint(asset.path))
    assert.deepEqual(await readFile(asset.path), await readFile(p.assets[i].path))
  }
  await checkSources(loaded, true, signal)
})

test('aborting mid-copy removes only the incomplete package', async (t) => {
  const { p, parent } = await fixture(t)
  await writeFile(join(parent, 'keep'), 'existing')
  const ctrl = new AbortController()
  await assert.rejects(
    packageProject(
      p,
      parent,
      (fraction) => {
        if (fraction > 0 && fraction < 1) ctrl.abort()
      },
      ctrl.signal,
    ),
    { name: 'AbortError' },
  )
  assert.deepEqual(await readdir(parent), ['keep'])
  assert.equal(await readFile(join(parent, 'keep'), 'utf8'), 'existing')
  await assert.rejects(
    packageProject(p, parent, () => {}, AbortSignal.abort()),
    { name: 'AbortError' },
  )
})

test('changed media in a saved version is rejected before or during packaging', async (t) => {
  const { p, parent } = await fixture(t)
  const signal = AbortSignal.timeout(30_000)
  let changed = false
  await assert.rejects(
    packageProject(
      p,
      parent,
      (fraction) => {
        if (fraction > 0 && !changed) {
          changed = true
          appendFileSync(p.assets[1].path, 'replacement')
        }
      },
      signal,
    ),
    /变化/,
  )
  assert.deepEqual(await readdir(parent), [])
  await assert.rejects(
    packageProject(p, parent, () => {}, signal),
    /变更/,
  )
  assert.deepEqual(await readdir(parent), [])
})
