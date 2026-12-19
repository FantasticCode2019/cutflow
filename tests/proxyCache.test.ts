import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { binary } from '../src/desktop/media'
import { cachedPoster, trimProxyCache } from '../src/desktop/proxyCache'

async function directory(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 代理-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const key = 'a'.repeat(64)
const poster = key + '.poster.jpg'
const jpg = () =>
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=320x200',
    '-frames:v',
    '1',
    '-c:v',
    'mjpeg',
    '-f',
    'image2pipe',
    '-',
  ])

test('trim accounts for active files, evicts by last use and breaks ties by size', async (t) => {
  const dir = await directory(t)
  const files = [
    [key + '.mp4', 20, 10, 10],
    [key + '.m4a', 10, 20, 20],
    [key + '.peaks', 5, 20, 20],
    [key + '.8x128x72.jpg', 7, 30, 15],
    [poster, 3, 10, 40],
  ] as const
  for (const [name, size, atime, mtime] of files) {
    const path = join(dir, name)
    await writeFile(path, Buffer.alloc(size))
    await utimes(path, atime, mtime)
  }
  const active = new Set([join(dir, key + '.mp4')])
  await trimProxyCache(dir, active, 35)
  assert.deepEqual(
    (await readdir(dir)).sort(),
    files
      .filter((_, i) => i !== 1)
      .map(([name]) => name)
      .sort(),
  )
  await trimProxyCache(dir, active, 30)
  assert.deepEqual((await readdir(dir)).sort(), [key + '.mp4', key + '.8x128x72.jpg', poster].sort())
  await trimProxyCache(dir, active, 0)
  assert.deepEqual(await readdir(dir), [key + '.mp4'])
})

test('trim only accepts exact generated filenames and leaves unrelated data and in-progress writes alone', async (t) => {
  const dir = await directory(t)
  const kept = [
    'notes.mp4',
    'music.m4a',
    'movie.jpg',
    key + '.mkv',
    key + '.jpg',
    key + '.mp4.' + crypto.randomUUID() + '.mp4',
    poster + '.' + crypto.randomUUID(),
    key + '.8x128x72.jpg.' + crypto.randomUUID(),
    '0' + key + '.mp4',
    'z'.repeat(64) + '.mp4',
  ]
  for (const name of kept) await writeFile(join(dir, name), 'preserve')
  const folder = join(dir, key + '.mp4')
  await mkdir(folder)
  await writeFile(join(folder, poster), 'nested')
  await link(join(dir, 'movie.jpg'), join(dir, poster))
  await writeFile(join(dir, key + '.peaks'), 'evict')
  await trimProxyCache(dir, new Set(), -1)
  assert.equal(await readFile(join(dir, key + '.peaks'), 'utf8'), 'evict')
  await trimProxyCache(dir, new Set(), 0)
  assert.deepEqual((await readdir(dir)).sort(), [...kept, key + '.mp4', poster].sort())
  assert.equal(await readFile(join(folder, poster), 'utf8'), 'nested')
  await trimProxyCache(join(dir, '不存在'), new Set(), 0)
})

test('poster reuse bypasses a second decode, coalesces concurrent loads and repairs corrupt JPEG files', async (t) => {
  const dir = await directory(t),
    jpeg = jpg(),
    expected = 'data:image/jpeg;base64,' + jpeg.toString('base64')
  let calls = 0
  const decode = async () => {
    calls++
    return jpeg
  }
  const both = await Promise.all([cachedPoster(dir, key, decode), cachedPoster(dir, key, decode)])
  assert.deepEqual(both, [expected, expected])
  assert.equal(calls, 1)
  assert.equal(await cachedPoster(dir, key, decode), expected)
  assert.equal(calls, 1)
  for (const broken of [jpeg.subarray(0, 20), Buffer.alloc(1024 ** 2 + 1)]) {
    await writeFile(join(dir, poster), broken)
    assert.equal(await cachedPoster(dir, key, decode), expected)
    assert.deepEqual(await readFile(join(dir, poster)), jpeg)
  }
  assert.equal(calls, 3)
  assert.deepEqual(await readdir(dir), [poster])
})

test('poster generation failure is nonfatal, cancellation propagates and keys cannot traverse directories', async (t) => {
  const dir = await directory(t)
  const controller = new AbortController()
  await assert.rejects(
    cachedPoster(dir, '../' + key, async () => jpg()),
    /编号/,
  )
  assert.equal(
    await cachedPoster(dir, key, async () => {
      throw Error('decode')
    }),
    undefined,
  )
  assert.equal(await cachedPoster(dir, key, async () => Buffer.from('corrupt')), undefined)
  await assert.rejects(
    cachedPoster(
      dir,
      key,
      async () => {
        controller.abort()
        return undefined
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  )
  assert.deepEqual(await readdir(dir), [])
})

test('cache operations neither read nor replace symlinked targets', async (t) => {
  const dir = await directory(t),
    cache = join(dir, 'proxies'),
    alias = join(dir, 'alias')
  await mkdir(cache)
  const outside = join(dir, 'original.jpg')
  await writeFile(outside, jpg())
  try {
    await symlink(outside, join(cache, poster))
    await symlink(cache, alias, 'dir')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return t.skip('需要创建符号链接的权限')
    throw error
  }
  await writeFile(join(cache, key + '.mp4'), 'original')
  await trimProxyCache(alias, new Set(), 0)
  assert.equal(await readFile(join(cache, key + '.mp4'), 'utf8'), 'original')
  await trimProxyCache(cache, new Set(), 0)
  assert.equal(await cachedPoster(cache, key, async () => undefined), undefined)
  assert.equal(await cachedPoster(alias, key, async () => undefined), undefined)
  await cachedPoster(cache, key, async () => jpg())
  assert.ok((await lstat(join(cache, poster))).isSymbolicLink())
})
