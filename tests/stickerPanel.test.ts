import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { test } from 'node:test'
import { layerValues, validateLayer } from '../src/core/layers'
import { stickerCatalog, stickerFile, stickerFilename } from '../src/core/stickerCatalog'
import { stickerIntro, stickerIntros } from '../src/core/stickers'
import type { Asset } from '../src/core/types'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { builtinStickerPath, readGif } from '../src/desktop/stickerFiles'
import { stickerId } from '../src/ui/stickerPlacement'

const root = resolve('resources/stickers')
test('built-in designs have still thumbnails and stable private copies, with no arbitrary path access', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), '贴纸目录-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  await assert.rejects(builtinStickerPath('../other', root, profile), /找不到内置贴纸/)
  assert.equal(new Set(stickerCatalog.map((s) => s.key)).size, stickerCatalog.length)
  for (const entry of stickerCatalog) {
    const path = await builtinStickerPath(entry.key, root, profile)
    assert.equal(await builtinStickerPath(entry.key, root, profile), path)
    assert(stickerFilename(basename(path)))
    assert.equal(await mediaFingerprint(path), entry.fingerprint, entry.key)
    assert.equal((await readFile(join(root, entry.key + '.png'))).toString('ascii', 1, 4), 'PNG')
    assert((await readFile(join(root, stickerFile(entry)))).equals(await readFile(path)))
  }
  const path = await builtinStickerPath('heart', root, profile)
  const asset: Asset = {
    path,
    id: 'a',
    kind: 'video',
    name: basename(path),
    gif: true,
    width: 288,
    height: 288,
    duration: 1,
    url: '',
    hasAudio: false,
    fps: 20,
    fingerprint: await mediaFingerprint(path),
  }
  assert.equal(stickerId(asset), 'heart')
  const imported = { ...asset, path: join(root, 'heart.gif'), name: 'heart.gif' }
  assert.equal(stickerId(imported), 'asset:' + asset.fingerprint)
  assert.equal(stickerId({ ...asset, path: join(profile, asset.name) }), 'asset:' + asset.fingerprint)
  assert.deepEqual(Buffer.from(await readGif(asset)), await readFile(path))
  await assert.rejects(readGif(undefined), /请先导入/)
  await assert.rejects(readGif({ ...asset, gif: false }), /请先导入/)
  await writeFile(path, 'changed')
  await assert.rejects(readGif(asset), /文件已变化/)
  await assert.rejects(builtinStickerPath('heart', root, profile), /已被修改/)
  assert.equal(await readFile(path, 'utf8'), 'changed')
  await unlink(path)
  await assert.rejects(readGif(asset), /ENOENT/)
  assert.equal(await builtinStickerPath('heart', root, profile), path)
  assert.equal(await mediaFingerprint(path), asset.fingerprint)
})

test('sticker intros land on the chosen pose within a short or previously split layer', () => {
  const base = { track: 2, sticker: true, x: 80, y: 90, scale: 190, opacity: 74, rotation: 172 }
  const rate = 30000 / 1001,
    offset = 8.2
  for (const style of stickerIntros) {
    for (const length of [4 / rate, 2]) {
      const next = stickerIntro(base, offset, length, rate, style)
      validateLayer(next, offset + length)
      assert.equal(next.keys![0].time, offset)
      assert(next.keys!.at(-1)!.time < offset + length)
      for (const key of next.keys!) {
        const frame = (key.time - offset) * rate
        assert(Math.abs(Math.round(frame) - frame) < 1e-6)
      }
      assert.notDeepEqual(layerValues(next, offset), layerValues(base, offset))
      assert.deepEqual(layerValues(next, offset + length), layerValues(base, offset))
    }
  }
  assert.throws(() => stickerIntro(base, offset, 3 / rate, rate, '上浮'), /4 帧/)
})
