import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { runInNewContext } from 'node:vm'
import {
  brandTags,
  isBrandCommand,
  isBrandItems,
  searchBrand,
  type BrandCommand,
} from '../src/core/brandLibrary'
import { AssetRegistry } from '../src/desktop/assetRegistry'
import { BrandLibrary } from '../src/desktop/brandLibrary'
import { DesktopJobs } from '../src/desktop/jobs'
import { mediaFingerprint } from '../src/desktop/projectMedia'

const signal = () => AbortSignal.timeout(30_000)
const sticker = (file: string) => resolve('resources/stickers', file)

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'cutflow-brand-'))
  const registry = new AssetRegistry(join(root, 'proxies'), () => {})
  const picks: string[][] = []
  const open = () =>
    new BrandLibrary(root, registry, async () => {
      const choice = picks.shift()
      assert.ok(choice, 'Unexpected file dialog')
      return choice
    })
  const library = open()
  const change = async (command: BrandCommand) => {
    const items = await library.command(command, signal())
    assert.ok(isBrandItems(items))
    return items
  }
  t.after(async () => {
    await registry.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  return { root, library, registry, picks, open, change }
}

test('brand copies survive the original and index removal, resolve on demand and accept real project posters', async (t) => {
  const { root, registry, change, open } = await fixture(t)
  const file = join(root, '公司标志.png')
  await copyFile(sticker('star.png'), file)
  const [source] = await registry.ingest([file], signal())
  assert.match(source.poster!, /^data:image\/jpeg;base64,/)
  const [item] = await change({
    action: 'add',
    assetId: source.id,
    mode: 'copy',
    role: 'sticker',
    tags: [' 主页 ', 'Logo', 'ＬＯＧＯ'],
  })
  assert.deepEqual(item.tags, ['主页', 'Logo'])
  assert.equal(item.poster, source.poster)
  assert.equal(item.fingerprint, source.fingerprint)
  assert.ok(item.still && !item.offline)
  assert.ok(!JSON.stringify(item).includes(root))
  assert.equal(await open().load(item.id, 1, signal(), [source.id]), source)
  registry.retain([])
  await rm(file)
  const restart = open()
  assert.deepEqual(await restart.command({ action: 'list' }), [item])
  assert.equal(registry.assets.size, 0)
  assert.equal(registry.paths.size, 0)
  const asset = await restart.load(item.id, 0, signal())
  assert.notEqual(asset.id, source.id)
  assert.notEqual(asset.path, file)
  assert.equal(asset.name, item.name)
  assert.equal(registry.assets.size, 1)
  assert.equal(registry.paths.get('still-' + asset.id), asset.path)
  assert.deepEqual(await restart.command({ action: 'remove', id: item.id }), [])
  await assert.rejects(restart.load(item.id, 0, signal()), /找不到/)
  assert.deepEqual(await readFile(asset.path), await readFile(sticker('star.png')))
  assert.equal(registry.assets.get(asset.id), asset)
})

test('damaged copies can be restored without overwriting the changed file or exposing a stale asset', async (t) => {
  const { library, change, picks, registry } = await fixture(t)
  const original = sticker('star.png')
  const replacement = sticker('ring.png')
  picks.push([original], [replacement], [original])
  const [item] = await change({ action: 'add', mode: 'copy' })
  const asset = await library.load(item.id, 0, signal())
  await copyFile(replacement, asset.path)
  assert.equal((await change({ action: 'list' }))[0].offline, true)
  await assert.rejects(change({ action: 'add', mode: 'reference', assetId: asset.id }), /不匹配/)
  const relink = { action: 'relink', id: item.id } as const
  await assert.rejects(change(relink), /不匹配/)
  assert.deepEqual(await change(relink), [item])
  const restored = await library.load(item.id, 1, signal(), [asset.id])
  assert.notEqual(restored.path, asset.path)
  assert.deepEqual(await readFile(restored.path), await readFile(original))
  assert.deepEqual(await readFile(asset.path), await readFile(replacement))
  assert.equal(registry.assets.size, 2)
})

test('same names coexist, duplicates merge tags and a copy never falls back to an external reference', async (t) => {
  const { root, picks, change, registry, library } = await fixture(t)
  const folder = join(root, '第二组')
  await mkdir(folder)
  const a = join(root, '片尾.gif')
  const b = join(folder, '片尾.gif')
  await copyFile(sticker('heart.gif'), a)
  await copyFile(sticker('spark.gif'), b)
  picks.push([a, a, b], [a], [a])
  const items = await change({ action: 'add', mode: 'reference', tags: ['节目'], role: 'sticker' })
  assert.equal(items.length, 2)
  const [first, other] = items
  assert.equal(first.name, other.name)
  assert.notEqual(first.id, other.id)
  assert.ok(first.gif && first.poster && other.poster)
  const [upgraded] = await change({ action: 'add', mode: 'copy', tags: ['节目', 'NEW'] })
  assert.equal(upgraded.id, first.id)
  assert.equal(upgraded.mode, 'copy')
  assert.deepEqual(upgraded.tags, ['节目', 'NEW'])
  const again = await change({ action: 'add', mode: 'reference' })
  assert.deepEqual(again, [upgraded, other])
  assert.deepEqual(searchBrand(again, '片尾   贴纸，new'), [upgraded])
  assert.deepEqual(searchBrand(again, '引用 GIF'), [other])
  const [edited] = await change({ action: 'edit', id: first.id, tags: ['片头'] })
  assert.equal(edited.role, undefined)
  assert.deepEqual(edited.tags, ['片头'])
  assert.equal(registry.assets.size, 0)
  const loaded = await library.load(first.id, 1, signal())
  assert.ok(loaded.gif && loaded.gifFrameTimes?.length)
  assert.equal(loaded.fingerprint, first.fingerprint)
})

// A mono PCM fixture larger than all three fingerprint samples. Byte 80,000
// lies outside the sampled regions, so these files have identical project fingerprints.
function wave() {
  const data = Buffer.alloc(320044)
  data.write('RIFF')
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(16000, 24)
  data.writeUInt32LE(32000, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(data.length - 44, 40)
  return data
}

test('reference detects missing or substituted bytes and only reconnects a matching original', async (t) => {
  const { root, library, change, picks, registry, open } = await fixture(t)
  const old = join(root, 'music.wav')
  const moved = join(root, 'renamed.wav')
  const content = wave()
  await writeFile(old, content)
  picks.push([old])
  const [item] = await change({ action: 'add', mode: 'reference', tags: ['主题曲'] })
  assert.equal(item.kind, 'audio')
  await assert.rejects(change({ action: 'edit', id: item.id, tags: [], role: 'main' }), /用途/)
  await rename(old, moved)
  assert.equal((await change({ action: 'list' }))[0].offline, true)
  content[80000] = 1
  await writeFile(old, content)
  assert.equal(await mediaFingerprint(old), await mediaFingerprint(moved))
  assert.equal((await change({ action: 'list' }))[0].offline, true)
  await assert.rejects(library.load(item.id, 0, signal()), /离线/)
  assert.equal(registry.assets.size, 0)
  picks.push([], [old], [moved], [old])
  const relink = { action: 'relink', id: item.id } as const
  assert.equal(await library.command(relink), null)
  await assert.rejects(library.command(relink), /不匹配/)
  assert.equal((await change({ action: 'list' }))[0].offline, true)
  assert.deepEqual(await change(relink), [item])
  const pair = await change({ action: 'add', mode: 'reference' })
  assert.equal(pair.length, 2)
  assert.notEqual(pair[0].id, pair[1].id)
  const connected = await open().load(item.id, 0, signal())
  assert.equal(connected.path, moved)
  const different = await library.load(pair[1].id, 1, signal(), [connected.id])
  assert.equal(different.path, old)
  assert.notEqual(different.id, connected.id)
  assert.equal(registry.assets.size, 2)
  assert.equal(await library.load(item.id, 1000, signal(), [different.id, connected.id]), connected)
  assert.equal(registry.assets.size, 2)
  await change({ action: 'remove', id: item.id })
  assert.deepEqual(await readFile(moved), wave())
})

test('repeated library checks reuse positive and negative results until the media revision changes', async (t) => {
  const { root, picks, change, library, open } = await fixture(t)
  const file = join(root, '节目.wav')
  await writeFile(file, wave())
  picks.push([file])
  const [item] = await change({ action: 'add', mode: 'reference' })
  const reads = t.mock.method(fs, 'createReadStream')
  syncBuiltinESMExports()
  const count = () => reads.mock.calls.filter((call) => call.arguments[0] === file).length
  const offline = async () => (await change({ action: 'list' }))[0].offline
  try {
    assert.equal(await offline(), false)
    assert.equal(count(), 0)
    await utimes(file, 1, 1)
    assert.equal(await offline(), false)
    assert.equal(await offline(), false)
    assert.equal(count(), 1)
    const replacement = wave()
    replacement[80000] = 1
    await writeFile(file, replacement)
    await utimes(file, 2, 2)
    assert.equal(await offline(), true)
    assert.equal(await offline(), true)
    await assert.rejects(library.load(item.id, 0, signal()), /离线/)
    assert.equal(count(), 2)
    // Never persist a cached failure or share it between open instances.
    assert.equal((await open().command({ action: 'list' }))![0].offline, true)
    assert.equal(count(), 3)
    await writeFile(file, wave())
    await utimes(file, 3, 3)
    assert.equal(await offline(), false)
    assert.equal(await offline(), false)
    assert.equal(count(), 4)
  } finally {
    reads.mock.restore()
    syncBuiltinESMExports()
  }
})

test('a stale library writer preserves the other instance’s index and discards only its own copy', async (t) => {
  const { root, registry, change, picks } = await fixture(t)
  const folder = join(root, 'brand-library-v1')
  picks.push([sticker('star.png')])
  const [original] = await change({ action: 'add', mode: 'copy' })
  const files = (await readdir(folder)).sort()
  const stale = new BrandLibrary(root, registry, async () => {
    // This instance read the old index before opening the picker.
    await change({ action: 'edit', id: original.id, tags: ['其他窗口'] })
    return [sticker('ring.png')]
  })
  await assert.rejects(stale.command({ action: 'add', mode: 'copy' }), /刷新.*重试/)
  assert.deepEqual((await readdir(folder)).sort(), files)
  const current = [{ ...original, tags: ['其他窗口'] }]
  assert.deepEqual(await stale.command({ action: 'list' }), current)
  assert.deepEqual(await change({ action: 'list' }), current)
  assert.deepEqual(await stale.command({ action: 'edit', id: original.id, tags: ['重试'] }), [
    { ...original, tags: ['重试'] },
  ])
})

test('first library publication also detects a competing writer before the index exists', async (t) => {
  const { root, registry, picks, change } = await fixture(t)
  picks.push([sticker('heart.gif')])
  const stale = new BrandLibrary(root, registry, async () => {
    await change({ action: 'add', mode: 'reference' })
    return [sticker('star.png')]
  })
  await assert.rejects(stale.command({ action: 'add', mode: 'copy' }), /刷新.*重试/)
  assert.deepEqual(await readdir(join(root, 'brand-library-v1')), ['index.json'])
  assert.equal((await change({ action: 'list' }))[0].name, 'heart.gif')
})

test('an ordinary import does not cancel a brand library job', async (t) => {
  const { root, registry } = await fixture(t)
  const jobs = new DesktopJobs(() => {})
  const library = new BrandLibrary(root, registry, async () => {
    await jobs.run('import', async () => assert.ok(jobs.has('brand')))
    return [sticker('star.png')]
  })
  const items = await jobs.run('brand', (s) => library.command({ action: 'add', mode: 'copy' }, s))
  assert.equal(items?.[0].name, 'star.png')
  assert.equal(jobs.has('brand'), false)
})

test('failed multi-select rolls back private copies and cancelled actions leave the index intact', async (t) => {
  const { root, library, picks, change } = await fixture(t)
  const folder = join(root, 'brand-library-v1')
  picks.push([sticker('star.png'), join(root, 'invalid.txt')], [], [sticker('star.png')])
  await assert.rejects(change({ action: 'add', mode: 'copy' }), /本地媒体/)
  assert.deepEqual(await readdir(folder), [])
  assert.equal(await library.command({ action: 'add', mode: 'reference' }), null)
  const [item] = await change({ action: 'add', mode: 'copy' })
  await assert.rejects(library.command({ action: 'remove', id: item.id }, AbortSignal.abort()), {
    name: 'AbortError',
  })
  await assert.rejects(change({ action: 'add', mode: 'copy', assetId: 'unknown' }), /先导入/)
  await assert.rejects(library.load('../index.json', 0, signal()), /找不到/)
  await assert.rejects(library.load(item.id, 1000, signal()), /最多/)
  assert.deepEqual(await change({ action: 'list' }), [item])
  const index = join(folder, 'index.json')
  const [row] = JSON.parse(await readFile(index, 'utf8'))
  const malformed = JSON.stringify([{ ...row, source: '../outside' }])
  await writeFile(index, malformed)
  await assert.rejects(change({ action: 'remove', id: item.id }), /索引损坏/)
  assert.equal(await readFile(index, 'utf8'), malformed)
})

test('brand IPC commands only accept known fields, validated tags and opaque IDs across realms', () => {
  assert.ok(isBrandCommand(runInNewContext('({action:"add",mode:"copy",tags:["logo"]})')))
  assert.ok(isBrandCommand({ action: 'add', mode: 'reference', assetId: undefined, role: undefined }))
  for (const command of [
    { action: 'add', mode: 'copy', path: '/other.mov' },
    { action: 'add', mode: 'copy', assetId: '/other.mov' },
    { action: 'relink', id: '0'.repeat(64), path: '/other.mov' },
    { action: 'remove', id: '../asset' },
    { action: 'add', mode: 'copy', tags: new Array(1) },
    { action: 'add', mode: 'copy', tags: ['x'.repeat(65)] },
    { action: 'add', mode: 'copy', role: 'arbitrary' },
    { action: 'choose', mode: 'copy' },
  ])
    assert.equal(isBrandCommand(command), false)
  assert.throws(() => brandTags(['a\nb']), /标签/)
})
