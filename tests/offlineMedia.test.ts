import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { priorSteps } from '../src/core/history'
import type { Asset, Project } from '../src/core/types'
import { AssetRegistry } from '../src/desktop/assetRegistry'
import {
  canOpenOffline,
  makeOffline,
  matchOffline,
  validateOfflineReplacement,
} from '../src/desktop/offlineMedia'
import { openProject } from '../src/desktop/openProject'
import { checkRecipeSources, checkSources, mediaFingerprint } from '../src/desktop/projectMedia'
import { ProjectStore, saveProjectFile } from '../src/desktop/projectStore'

const signal = () => AbortSignal.timeout(10_000)
const fingerprint = 'a'.repeat(64)
const legacy = (path: string, duration = 10, hash = fingerprint) =>
  ({ id: 'saved-id', path, duration, fingerprint: hash }) as Asset
const ref: Asset = {
  ...legacy('/old/video.mp4'),
  kind: 'video',
  name: 'fake',
  width: 1080,
  height: 1920,
  fps: 29.97,
  hasAudio: false,
  url: 'cutmedia://local/fake',
}

async function temp(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'cutflow-offline-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}

test('offline records keep only validated metadata and receive fresh, unplayable session IDs', () => {
  const source = {
    ...ref,
    imageUrl: 'https://invalid/image',
    poster: 'data:image/png;base64,ABC',
    gifFrameTimes: [1, 2],
    peaks: [0.5],
  }
  const asset = makeOffline(source)
  assert.match(asset.id, /^[0-9a-f-]{36}$/)
  assert.notEqual(asset.id, makeOffline(source).id)
  assert.deepEqual(asset, {
    id: asset.id,
    path: ref.path,
    name: 'video.mp4',
    fingerprint,
    duration: 10,
    kind: 'video',
    width: 1080,
    height: 1920,
    fps: 29.97,
    hasAudio: false,
    url: '',
    offline: true,
  })
  assert.deepEqual({ ...makeOffline(asset), id: asset.id }, asset)
  const sound = makeOffline({
    ...ref,
    kind: 'audio',
    path: '/old/interview.flac',
    width: 0,
    height: 0,
    fps: 0,
    hasAudio: true,
    recording: true,
  })
  assert.equal(sound.recording, true)
  assert.equal(sound.kind, 'audio')
})

test('old references retain timing for pictures, animated stickers, music and trimmed video across platforms', () => {
  const clip = makeOffline(legacy('C:\\old\\短片.MOV'))
  const music = makeOffline(legacy('/old/background.M4A', 3))
  const gif = makeOffline(legacy('/old/heart.GIF', 0.9))
  const still = makeOffline(legacy('/old/合照.JPEG', 5))
  assert.equal(clip.name, '短片.MOV')
  assert.equal(clip.kind, 'video')
  assert.equal(music.kind, 'audio')
  assert.equal(gif.gif, true)
  assert.equal(gif.hasAudio, false)
  assert.equal(still.still, true)
  assert.equal(still.hasAudio, false)
  const timeline = checkProject({
    ...blank(),
    assets: [clip, music, gif, still],
    sequence: [clip.id, still.id],
    ranges: [
      { in: 1, out: 7 },
      { in: 0, out: 4 },
    ],
    operations: [
      { kind: 'speed', id: 's', start: 0, end: 6, value: 2, status: 'applied' },
      { kind: 'music', id: 'm', start: 0, end: 10, assetId: music.id, status: 'applied' },
      {
        kind: 'overlay',
        id: 'g',
        start: 1,
        end: 9,
        assetId: gif.id,
        status: 'applied',
        layer: { track: 1, sticker: true, x: 50, y: 50, scale: 35, rotation: 0, opacity: 100 },
      },
    ],
  })
  assert.equal(timeline.duration, 7)
  assert.equal(timeline.music[0].end, 7)
  assert.equal(timeline.overlays![0].end, 6)
})

test('missing fingerprints, invalid paths, partial and contradictory metadata cannot invent placeholders', () => {
  const invalid: unknown[] = [
    null,
    {},
    legacy('movie.mp4'),
    legacy('../a.mp4'),
    legacy('file:///a.mp4'),
    legacy('//network/x.mp4'),
    legacy('\\\\share\\x.mp4'),
    legacy('/old/../x.mp4'),
    legacy('/old/x\0.mp4'),
    legacy('/old/x.txt'),
    legacy('/old/animation.gif', 121),
    legacy('/old/still.png', 8),
    legacy('/old/a.mp4', 0),
    legacy('/old/a.mp4', Infinity),
    legacy('/old/a.mp4', Number.MAX_VALUE),
    legacy('/old/a.mp4', 1, 'G'.repeat(64)),
    { ...ref, fingerprint: undefined },
    { ...ref, duration: '12' },
    { ...ref, width: NaN },
    { ...ref, height: -1 },
    { ...ref, width: 1.9 },
    { ...ref, width: undefined },
    { ...ref, hasAudio: 'yes' },
    { ...ref, fps: Infinity },
    { ...ref, fps: -1 },
    { ...ref, kind: 'music' },
    { ...ref, kind: 'audio' },
    { ...ref, recording: true },
    { ...ref, gif: true },
    { ...ref, still: true },
    { ...ref, gif: null },
    { ...ref, path: '/old/x.gif', gif: true, width: 8000 },
    { ...ref, path: '/old/x.png', duration: 5, still: true, fps: 30, width: 16385 },
    { ...legacy('/old/x.mp4'), width: 1920 },
  ]
  for (const value of invalid) {
    assert.equal(canOpenOffline(value as Asset), false, JSON.stringify(value))
    assert.throws(() => makeOffline(value as Asset), /关联原件/)
  }
})

test('folder matching prefers matching names, supports renamed files, and never substitutes the wrong bytes', async (t) => {
  const root = await temp(t)
  const folder = join(root, 'footage', 'moved')
  await mkdir(folder, { recursive: true })
  const copy = join(root, 'alias.mp4')
  await writeFile(copy, Buffer.alloc(280000, 6))
  const hash = await mediaFingerprint(copy)
  const chosen = join(folder, 'TAKE.MP4')
  await copyFile(copy, chosen)
  await writeFile(join(root, 'take.mp4'), Buffer.alloc(280000, 3))
  const a = makeOffline(legacy('/gone/take.mp4', 10, hash))
  const b = makeOffline(legacy('/gone/alias.mp4', 10, hash))
  const absent = makeOffline(legacy('/gone/missing.mp4'))
  const renamed = join(folder, '新 名 字.mp3')
  await writeFile(renamed, 'music')
  const c = makeOffline(legacy('D:\\music\\theme.mp3', 3, await mediaFingerprint(renamed)))
  assert.deepEqual(await matchOffline([c, ref, b, absent, a], root, signal()), [
    { id: c.id, path: renamed },
    { id: b.id, path: copy },
    { id: a.id, path: chosen },
  ])
  assert.deepEqual(await matchOffline([ref], root, signal()), [])
  await validateOfflineReplacement(c, renamed, signal())
  await assert.rejects(validateOfflineReplacement(a, join(root, 'take.mp4'), signal()), /不匹配/)
  await assert.rejects(validateOfflineReplacement(a, 'https://invalid/alias.mp4', signal()), /本地/)
  await assert.rejects(validateOfflineReplacement(ref, copy, signal()), /离线素材/)
  await writeFile(chosen, Buffer.alloc(280000, 1))
  await assert.rejects(validateOfflineReplacement(a, chosen, signal()), /不匹配/)
  assert.deepEqual(await matchOffline([a, b], root, signal()), [
    { id: a.id, path: copy },
    { id: b.id, path: copy },
  ])
})

test('image format is respected across renames and manual replacement', async (t) => {
  const root = await temp(t)
  const falseMatch = join(root, 'bad.png')
  const actual = join(root, 'new.jpg')
  await writeFile(falseMatch, 'bitmap')
  await copyFile(falseMatch, actual)
  const image = makeOffline(legacy('/old/original.jpeg', 5, await mediaFingerprint(actual)))
  assert.deepEqual(await matchOffline([image], root, signal()), [{ id: image.id, path: actual }])
  await validateOfflineReplacement(image, actual, signal())
  await assert.rejects(validateOfflineReplacement(image, falseMatch, signal()), /格式/)
})

test(
  'recursive search skips symlink files and directories, including a linked root',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await temp(t)
    const selected = join(root, 'selected')
    const outside = join(root, 'other')
    await mkdir(selected)
    await mkdir(outside)
    const source = join(outside, 'file.mp4')
    await writeFile(source, 'video')
    const asset = makeOffline(legacy('/old/file.mp4', 8, await mediaFingerprint(source)))
    const link = join(selected, 'file.mp4')
    const dir = join(selected, 'linked')
    await symlink(source, link)
    await symlink(outside, dir)
    await symlink(selected, join(selected, 'loop'))
    assert.deepEqual(await matchOffline([asset], selected, signal()), [])
    await assert.rejects(matchOffline([asset], dir + sep, signal()), /链接/)
    await assert.rejects(validateOfflineReplacement(asset, link, signal()), /不匹配/)
  },
)

test('folder scanning and direct relinking are bounded and cancellable', async (t) => {
  const root = await temp(t)
  const asset = makeOffline(ref)
  await mkdir(join(root, ...Array(17).fill('nested')), { recursive: true })
  await assert.rejects(matchOffline([asset], root, signal()), /范围过大/)
  await assert.rejects(matchOffline([asset], root, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(validateOfflineReplacement(asset, ref.path, AbortSignal.abort()), {
    name: 'AbortError',
  })
})

test('mixed imports keep changed footage and missing music out of the online batch without shifting clips', async (t) => {
  const root = await temp(t)
  const file = join(root, 'mixed.cutflow')
  const intro = { ...ref, path: join(root, 'intro.mp4') }
  const path = join(root, 'ready.mov')
  await writeFile(intro.path, 'replacement')
  await writeFile(path, 'original')
  const ready = { ...ref, id: 'ready', path, fingerprint: await mediaFingerprint(path) }
  const sound = { ...legacy(join(root, 'sound.mp3')), id: 'sound' }
  await writeFile(
    file,
    JSON.stringify({
      ...blank(),
      assets: [intro, ready, sound],
      sequence: [ready.id, intro.id, ready.id],
      operations: [{ kind: 'music', id: 'm', assetId: sound.id, status: 'applied', start: 0, end: 10 }],
    }),
  )
  const missing: Asset[] = []
  const opened = await openProject(
    file,
    {
      registerOffline: (asset) => missing.push(asset),
      async ingest(files) {
        assert.deepEqual(files, [path])
        return [{ ...ready, id: 'fresh' }]
      },
    },
    async (source, changed, required) => {
      assert.equal(changed, source === intro.path)
      assert.ok(required)
      return 'offline'
    },
    signal(),
  )
  assert.ok(opened)
  const { project } = opened
  assert.deepEqual(
    project.assets.map((a) => a.path),
    [intro.path, path, sound.path],
  )
  assert.deepEqual(project.sequence, ['fresh', missing[0].id, 'fresh'])
  assert.equal(project.operations[0].assetId, missing[1].id)
  assert.deepEqual(
    await checkRecipeSources(project, signal()),
    missing.map((a) => a.id),
  )
  assert.equal(checkProject(project).duration, 30)
})

test('offline save and autosave preserve undo and variants without registering a playable source', async (t) => {
  const root = await temp(t)
  const source = join(root, 'source.cutflow')
  const missing = { ...ref, path: join(root, 'missing.mp4') }
  const before: Project = { ...blank(), assets: [missing], sequence: [missing.id] }
  const after: Project = {
    ...before,
    revision: 1,
    ranges: [{ in: 1, out: 8 }],
    versions: [{ id: 'v', name: '完整', sequence: before.sequence, ratio: before.ratio, operations: [] }],
  }
  await saveProjectFile(
    source,
    after,
    priorSteps([
      { project: before, action: '导入' },
      { project: after, action: '修剪' },
    ]),
  )
  const registry = new AssetRegistry(root, () => assert.fail('offline imports must skip all media jobs'))
  t.after(() => registry.shutdown())
  const ids = new Set([missing.id])
  async function reopen(file: string) {
    const loaded = await openProject(
      file,
      registry,
      async (_path, changed, required, asset) => {
        assert.ok(required && !changed && canOpenOffline(asset))
        return 'offline'
      },
      signal(),
    )
    assert.ok(loaded)
    const { project, history } = loaded
    const [asset] = project.assets
    assert.ok(asset.offline && !ids.has(asset.id))
    ids.add(asset.id)
    assert.equal(asset.width, missing.width)
    assert.equal(asset.fps, missing.fps)
    assert.equal(asset.hasAudio, false)
    assert.equal(asset.url, '')
    assert.equal(registry.offlineAsset(asset.id), asset)
    assert.equal(registry.paths.size, 0)
    assert.equal(registry.assets.size, 0)
    assert.deepEqual(project.sequence, [asset.id])
    assert.deepEqual(project.versions?.[0].sequence, [asset.id])
    assert.deepEqual(
      history.map((row) => row.action),
      ['导入'],
    )
    assert.deepEqual(history[0].project.sequence, [asset.id])
    assert.equal(registry.hydrate(history[0].project, true).duration, 10)
    assert.throws(() => registry.hydrate(project), /离线/)
    assert.equal(registry.hydrate(project, true).duration, 7)
    return loaded
  }
  const { project, history } = await reopen(source)
  await assert.rejects(checkSources(project), /离线/)
  assert.deepEqual(await checkRecipeSources(project, signal()), project.sequence)
  const copy = join(root, 'copy.cutflow')
  const store = new ProjectStore(root)
  const draftId = randomUUID()
  const steps = priorSteps([...history, { project, action: '修剪' }])
  await saveProjectFile(copy, project, steps)
  await store.backup(draftId, project, steps)
  registry.retain([])
  assert.throws(() => registry.offlineAsset(project.sequence[0]), /失效/)
  for (const file of [copy, (await store.resolve(draftId)).file]) {
    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(saved.assets[0].offline, undefined)
    assert.equal(saved.assets[0].url, undefined)
    await reopen(file)
  }
})
