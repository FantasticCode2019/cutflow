import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { blank, checkProject, serialize, usedAssets } from '../src/core/document'
import { frameSize } from '../src/core/bridge'
import { mediaResponse } from '../src/desktop/streams'
import { previewBudget } from '../src/desktop/macPreview'

test('preview budgets limit simultaneous proxy stages and read-ahead on smaller Macs', () => {
  const GiB = 1024 ** 3
  assert.deepEqual(previewBudget(8, 8 * GiB), { threads: 2, readAhead: 128 * 1024 })
  assert.deepEqual(previewBudget(8, 16 * GiB), { threads: 3, readAhead: 256 * 1024 })
  assert.deepEqual(previewBudget(11, 18 * GiB), { threads: 4, readAhead: 256 * 1024 })
  assert.equal(previewBudget(3, 16 * GiB).threads, 1)
  assert.equal(previewBudget(24, 64 * GiB).threads, 4)
})

test('media protocol restricts requests to registered identifiers and serves only requested bytes', async () => {
  const path = 'samples/veo_sea.mp4'
  const original = await readFile(path)
  const assets = new Map([['id', path]])
  const get = (range: string, url = 'cutmedia://local/id', method = 'GET') =>
    mediaResponse(new Request(url, { headers: { Range: range }, method }), assets)
  assert.equal((await get('bytes=10-', 'cutmedia://local/other')).status, 404)
  assert.equal((await get('bytes=10-', 'cutmedia://evil/id')).status, 404)
  const response = await get('bytes=10-63')
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('Content-Range'), 'bytes 10-63/' + original.byteLength)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), original.subarray(10, 64))
  assert.deepEqual(Buffer.from(await (await get('bytes=-32')).arrayBuffer()), original.subarray(-32))
  assert.equal((await get('bytes=4-2')).status, 416)
  assert.equal((await get('bytes=999999999-')).status, 416)
  assert.equal((await get('bytes=0-', undefined, 'HEAD')).body, null)
})
test('documents retain original references only and reject invalid edits even while disabled', () => {
  const p = blank()
  p.assets = [
    {
      id: 'one',
      name: 'source',
      url: 'cutmedia://local/one',
      path: '/tmp/input.mov',
      duration: 8,
      kind: 'video',
      width: 720,
      height: 1280,
      hasAudio: true,
      fps: 24,
      poster: 'data:image/jpeg;base64,...',
      peaks: [0.4],
    },
  ]
  p.sequence = ['one']
  assert.equal(checkProject(p).duration, 8)
  assert.deepEqual(JSON.parse(serialize(p)).assets, [{ id: 'one', path: '/tmp/input.mov' }])
  assert.deepEqual(frameSize({ ...p, ratio: 'original' }, 1080), { width: 1080, height: 1920 })
  assert.deepEqual(frameSize({ ...p, ratio: '1:1' }, 720), { width: 720, height: 720 })
  p.operations = [{ id: 'bad', kind: 'cut', start: 3, end: 9, status: 'disabled' }]
  assert.throws(() => checkProject(p))
})

test('the project asset cap is enforced on both validation and save', () => {
  const p = blank()
  p.assets = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i),
    path: String(i) + '.mp4',
    kind: 'video',
    duration: 1,
    name: String(i),
    url: '',
    width: 640,
    height: 360,
    hasAudio: false,
    fps: 30,
  }))
  assert.doesNotThrow(() => checkProject(p))
  assert.equal(JSON.parse(serialize(p)).assets.length, 1000)
  p.assets.push({ ...p.assets[0], id: 'overflow' })
  assert.throws(() => checkProject(p), /1000/)
  assert.throws(() => serialize(p), /1000/)
})

test('library removal excludes all referenced media including disabled layers and other variants', () => {
  const p = blank()
  p.sequence = ['main']
  p.operations = [{ id: 'a', kind: 'music', assetId: 'song', status: 'disabled', start: 0, end: 2 }]
  p.versions = [
    {
      id: 'v',
      name: 'v',
      ratio: '16:9',
      sequence: ['alt'],
      operations: [{ id: 'b', kind: 'overlay', assetId: 'overlay', status: 'pending', start: 1, end: 3 }],
    },
  ]
  assert.deepEqual([...usedAssets(p)], ['main', 'song', 'alt', 'overlay'])
  assert.deepEqual([...usedAssets(p, false)], ['main'])
})
