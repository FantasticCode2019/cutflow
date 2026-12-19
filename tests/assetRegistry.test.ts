import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank } from '../src/core/document'
import { AssetRegistry, validMedia } from '../src/desktop/assetRegistry'
import { DesktopJobs } from '../src/desktop/jobs'
import { openProject } from '../src/desktop/openProject'
import { probe } from '../src/desktop/media/assets'
import { binary } from '../src/desktop/media/runtime'

const video = resolve('samples/veo_sea.mp4')
const signal = () => new AbortController().signal
type Send = ConstructorParameters<typeof AssetRegistry>[1]

async function fixture(
  t: TestContext,
  send: Send = () => {},
  analyzePoster?: ConstructorParameters<typeof AssetRegistry>[2],
) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-registry-'))
  const cache = join(dir, 'cache')
  const registry = new AssetRegistry(cache, send, analyzePoster)
  t.after(async () => {
    await registry.shutdown()
    await rm(dir, { recursive: true, force: true })
  })
  return { registry, dir, cache }
}

test('registry accepts only local media and resolves renderer IDs to trusted assets', async (t) => {
  assert(validMedia(video))
  assert(validMedia(resolve('TEST.MOV')))
  for (const input of [
    'clip.mp4',
    '//server/share/clip.mp4',
    'https://example.org/clip.mp4',
    resolve('fake.txt'),
  ])
    assert(!validMedia(input))
  const { registry } = await fixture(t)
  const [asset] = await registry.ingest([video], signal())
  assert.equal(registry.paths.get(asset.id), video)
  assert.equal(asset.url, 'cutmedia://local/' + asset.id)
  const project = { ...blank(), assets: [{ ...asset, path: 'untrusted.mov' }], sequence: [asset.id] }
  assert.equal(registry.hydrate(project).clips[0].assetId, asset.id)
  assert.equal(project.assets[0], asset)
  registry.retain([])
  assert.throws(() => registry.hydrate(project), /重新导入/)
})

test('failed imports roll back just their own IDs and never emit partial batch updates', async (t) => {
  const events: string[] = []
  const { registry, dir } = await fixture(t, (name, data) => {
    if (typeof data !== 'string') events.push(data.id)
  })
  const existing = await registry.ingest([video], signal())
  await assert.rejects(registry.ingest([video, video, join(dir, 'missing.mp4')], signal()), /找不到本地素材/)
  assert.deepEqual([...registry.assets.keys()], [existing[0].id])
  assert.deepEqual([...registry.paths.keys()], [existing[0].id])
  const replacement = await registry.ingest([video], signal())
  assert.notEqual(existing[0].id, replacement[0].id)
  registry.discard(replacement)
  assert.deepEqual([...registry.assets.keys()], [existing[0].id])
  await registry.shutdown()
  assert(events.every((id) => id === existing[0].id))
})

test('retaining one still keeps its playback proxy and original URL without touching unrelated proofs', async (t) => {
  const { registry, dir } = await fixture(t)
  const still = join(dir, 'still.png')
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=160x90',
    '-frames:v',
    '1',
    still,
  ])
  const [photo, clip] = await registry.ingest([still, video], signal())
  registry.paths.set('proof', 'proof.mp4')
  assert.notEqual(registry.paths.get(photo.id), still)
  assert.equal(photo.imageUrl, 'cutmedia://local/still-' + photo.id)
  registry.retain([photo.id])
  assert(!registry.paths.has(clip.id))
  assert(registry.paths.has(photo.id))
  assert.equal(registry.paths.get('still-' + photo.id), still)
  registry.discard([photo])
  assert.deepEqual([...registry.paths.entries()], [['proof', 'proof.mp4']])
})

test('cancellation at poster analysis cannot publish a URL or leave a registered asset', async (t) => {
  const controller = new AbortController()
  const { registry } = await fixture(t, undefined, () => {
    controller.abort()
    return undefined
  })
  await assert.rejects(registry.ingest([video], controller.signal), { name: 'AbortError' })
  assert.equal(registry.assets.size, 0)
  assert.equal(registry.paths.size, 0)
})

test('cancelling a batch after a partial publish reclaims the published URLs and suppresses late events', async (t) => {
  const controller = new AbortController()
  const updates: string[] = []
  const { registry, cache } = await fixture(t, (name, data) => {
    if (name !== 'status') updates.push(name)
    if (data === '正在读取素材 2 / 2') {
      assert.equal(registry.assets.size, 1)
      controller.abort()
    }
  })
  await assert.rejects(registry.ingest([video, video], controller.signal), { name: 'AbortError' })
  assert.equal(registry.assets.size, 0)
  assert.equal(registry.paths.size, 0)
  await registry.shutdown()
  assert.deepEqual(updates, [])
  assert(
    (await readdir(cache)).every((file) =>
      /^[a-f0-9]{64}\.(poster\.jpg|8x128x72\.jpg|peaks|mp4)$/.test(file),
    ),
  )
})

test(
  'the first playable import does not wait for thumbnails or peaks and later imports stay independent',
  { timeout: 30_000 },
  async (t) => {
    const events = new Map<string, string>()
    let complete!: () => void
    const scanned = new Promise<void>((resolve) => {
      complete = resolve
    })
    const { registry } = await fixture(t, (name, data) => {
      if (typeof data === 'string') return
      events.set(name, data.id)
      if (events.size === 2) complete()
    })
    const controller = new AbortController()
    const [abandoned] = await registry.ingest([video], controller.signal)
    assert.equal(events.size, 0)
    controller.abort()
    assert(!registry.paths.has(abandoned.id))
    const [asset] = await registry.ingest([video], signal())
    await scanned
    assert.equal(events.get('strip'), asset.id)
    assert.equal(events.get('peaks'), asset.id)
    assert.equal(asset.peaks?.length, 1024)
    await registry.shutdown()
    assert.equal(registry.paths.size, 0)
  },
)

test('shutdown cancels in-flight work and prevents new probes, imports or progress', async (t) => {
  const statuses: string[] = []
  const { registry } = await fixture(t, (name, data) => {
    if (typeof data === 'string') statuses.push(data)
  })
  const pending = registry.ingest([video], signal())
  const done = registry.shutdown()
  await assert.rejects(pending, { name: 'AbortError' })
  await done
  await assert.rejects(registry.ingest([video], signal()), { name: 'AbortError' })
  await assert.rejects(probe('missing.mp4', AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(statuses.length, 0)
  assert.equal(registry.paths.size, 0)
})

test('a failed project check rolls back only assets acquired by that open request', async (t) => {
  const { registry, dir } = await fixture(t)
  const jobs = new DesktopJobs(() => {})
  const [existing] = await jobs.run('import', (s) => registry.ingest([video], s))
  registry.paths.set('proof', 'cached.mp4')
  const file = join(dir, 'bad.cutflow')
  await writeFile(
    file,
    JSON.stringify({
      ...blank(),
      assets: [{ id: 'original', path: video }],
      sequence: ['missing'],
    }),
  )
  await assert.rejects(
    jobs.run('import', (s) => openProject(file, registry, async () => assert.fail('unexpected relink'), s)),
    /时间线中的视频不存在/,
  )
  assert.deepEqual([...registry.assets.keys()], [existing.id])
  assert.deepEqual([...registry.paths.keys()], [existing.id, 'proof'])
  assert(!jobs.has('import'))
})
