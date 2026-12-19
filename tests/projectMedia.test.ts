import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { blank, serialize } from '../src/core/document'
import type { Asset } from '../src/core/types'
import { checkSources, locateMedia, mediaFingerprint, verifyLoaded } from '../src/desktop/projectMedia'
const signal = new AbortController().signal

async function makeAsset(dir: string, name: string): Promise<Asset> {
  const path = join(dir, name + '.mp4')
  await writeFile(path, Buffer.alloc(256 * 1024, name))
  return {
    id: name,
    name,
    path,
    kind: 'video',
    duration: 3,
    width: 640,
    height: 360,
    url: '',
    hasAudio: false,
    fps: 30,
    fingerprint: await mediaFingerprint(path),
  }
}

test('moving a folder between systems relinks only matching media, including versions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-link-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const assets = await Promise.all(['a', 'b', 'c'].map((n) => makeAsset(dir, n)))
  const p = {
    ...blank(),
    assets: assets.map((a) => ({ ...a, path: 'C:\\old\\' + a.name + '.mp4' })),
    sequence: ['a'],
    versions: [{ ...blank(), id: 'old', sequence: ['b'] }],
  }
  const requests: string[] = []
  const found = await locateMedia(
    p,
    () => true,
    async (path, changed, required) => {
      requests.push(path)
      assert.equal(changed, false)
      return required ? assets[0].path : 'skip'
    },
    signal,
  )
  assert.deepEqual(
    found?.files,
    assets.map((a) => a.path),
  )
  assert.deepEqual(requests, [p.assets[0].path])
  assert.ok(JSON.parse(serialize(p)).assets[0].fingerprint)
  assert.doesNotThrow(() => verifyLoaded(found!.kept, assets))
  assert.throws(() => verifyLoaded(found!.kept, [{ ...assets[0], duration: 5 }, ...assets.slice(1)]), /时长/)
  await rm(assets[1].path)
  await rm(assets[2].path)
  assert.equal(
    await locateMedia(
      p,
      () => true,
      async (path, changed, required) => {
        if (path === p.assets[0].path) return assets[0].path
        assert.ok(required)
        return null
      },
      signal,
    ),
    null,
  )
  const skipped = await locateMedia(
    { ...p, versions: [] },
    () => true,
    async (_, __, required) => (required ? assets[0].path : 'skip'),
    signal,
  )
  assert.deepEqual(skipped?.files, [assets[0].path])
})

test('same-size replacement is rejected before export and on reopen, legacy paths still load', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-change-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const a = await makeAsset(dir, 'a')
  const p = { ...blank(), assets: [a], sequence: ['a'] }
  await checkSources(p)
  const data = Buffer.alloc(256 * 1024, 'a')
  data[128 * 1024] = 11
  await writeFile(a.path, data)
  await assert.rejects(checkSources(p), /变更/)
  await assert.rejects(
    locateMedia(
      p,
      () => true,
      async (path, changed) => {
        assert.ok(changed)
        return path
      },
      signal,
    ),
    /不匹配/,
  )
  const legacy = { ...p, assets: [{ ...a, fingerprint: undefined }] }
  assert.deepEqual(
    (
      await locateMedia(
        legacy,
        () => true,
        async () => null,
        signal,
      )
    )?.files,
    [a.path],
  )
})
