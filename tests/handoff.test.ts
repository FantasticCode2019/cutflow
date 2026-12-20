import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, readdir, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { blank } from '../src/core/document'
import { handoffIds, hasTimeline, type HandoffTarget } from '../src/core/handoff'
import { checkRequest, checkReply } from '../src/desktop/ipc/validation'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { exportHandoff, reviewHandoff } from '../src/desktop/handoff'
import { binary, probe } from '../src/desktop/media'
import { schema } from '../src/cli/args'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args])
async function fixture(test: TestContext) {
  const parent = await mkdtemp(join(tmpdir(), '交接 #% -'))
  test.after(() => rm(parent, { recursive: true, force: true, maxRetries: 3 }))
  const file = join(parent, '原片.mp4')
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=r=30000/1001:s=160x90:d=1.01',
    '-f',
    'lavfi',
    '-i',
    'sine=f=330:d=1.01',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    file,
  )
  const a = { ...(await probe(file)), fingerprint: await mediaFingerprint(file) }
  const p = blank()
  p.name = '测试 <&>'
  p.fps = 29.97
  p.assets = [a, { ...a, id: 'unused', name: '未用.mp4', path: join(parent, '未用.mp4'), offline: true }]
  p.sequence = [a.id]
  p.operations = [
    { kind: 'cut', id: 'cut', start: 0.247, end: 0.484, status: 'applied' },
    { kind: 'caption', id: 'title', start: 0.05, end: 0.98, text: '潮汐', status: 'applied' },
  ]
  const run = (
    target: HandoffTarget,
    progress: (n: number) => void = () => {},
    signal = AbortSignal.timeout(60000),
  ) => exportHandoff(p, target, 720, parent, {}, progress, signal)
  return { p, parent, file, run }
}

test('handoff preview lists only main-track originals, validates IPC and limits, and never writes to the chosen directory', async (t) => {
  const { p, parent, file } = await fixture(t)
  const before = await readdir(parent)
  assert.deepEqual(Object.keys(schema().handoffTargets), handoffIds)
  assert(
    schema()
      .commands.find((c) => c.id === 'handoff')
      ?.options.some((o) => o.name === 'dry-run'),
  )
  for (const id of handoffIds) {
    const plan = await reviewHandoff(p, id, 720)
    assert.equal(plan.target, id)
    assert.equal(plan.blockers.length, 0, id)
    assert.deepEqual(plan.originals, hasTimeline(id) ? ['原片.mp4'] : [])
    assert(plan.estimatedBytes > 0)
    checkRequest('reviewHandoff', [p, id, 720])
    checkReply('reviewHandoff', plan)
    checkRequest('exportHandoff', [p, id, 1080, {}])
    assert.throws(() => checkReply('reviewHandoff', { ...plan, originals: [1] }))
  }
  for (const target of ['__proto__', 'toString', '../../draft', 1, {}])
    assert.throws(() => checkRequest('exportHandoff', [p, target, 1080, {}]))
  assert.throws(() => checkRequest('reviewHandoff', [p, 'edl', 480]))
  assert.deepEqual(await readdir(parent), before)
  p.fps = 60
  assert((await reviewHandoff(p, 'edl', 720)).blockers.length)
  await rename(file, file + '.offline')
  assert((await reviewHandoff(p, 'premiere', 720)).blockers.length)
})

test('CapCut handoff copies used sources, publishes exact numbered shots and keeps captions out of the fallback picture', async (t) => {
  const { file, p, run } = await fixture(t)
  const { directory, files, plan } = await run('capcut')
  assert.deepEqual(await readFile(file), await readFile(join(directory, 'media', '0001.mp4')))
  assert.equal(files.filter((f) => f.startsWith('media/')).length, 1)
  const manifest = JSON.parse(await readFile(join(directory, 'handoff.json'), 'utf8'))
  assert.equal(manifest.shots, 2)
  assert.equal(plan.shots, 2)
  assert.equal(manifest.target, 'capcut')
  assert.match(await readFile(join(directory, 'captions.srt'), 'utf8'), /潮汐/)
  const doc = JSON.parse(await readFile(join(directory, 'draft/draft_content.json'), 'utf8'))
  assert.equal(doc.materials.videos[0].path, join(directory, 'media', '0001.mp4'))
  const frames = (path: string) =>
    ff(
      '-i',
      join(directory, path),
      '-an',
      '-map',
      '0:v',
      '-vf',
      'scale=32:18',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    )
  const shots = files.filter((f) => f.startsWith('shots/'))
  assert.deepEqual(shots, ['shots/0001.mp4', 'shots/0002.mp4'])
  assert.deepEqual(Buffer.concat(shots.map(frames)), frames('picture.mp4'))
  p.operations = []
  const duplicate = await run('clips')
  assert(!duplicate.files.some((f) => f.startsWith('media/') || f.endsWith('.srt')))
  assert.equal(duplicate.plan.shots, 1)
  assert.deepEqual(
    await readFile(join(duplicate.directory, 'picture.mp4')),
    await readFile(join(duplicate.directory, 'shots/0001.mp4')),
  )
})

test('cancellation after source copy and a changed source cannot publish partial handoff packages', async (t) => {
  const { parent, file, run } = await fixture(t)
  const keep = await run('stems')
  const before = await readdir(parent)
  const ctrl = new AbortController()
  await assert.rejects(
    run(
      'finalcut',
      (n) => {
        if (n > 0) ctrl.abort()
      },
      ctrl.signal,
    ),
    { name: 'AbortError' },
  )
  assert.deepEqual(await readdir(parent), before)
  assert((await readFile(join(keep.directory, 'audio/mix.wav'))).length > 44)
  await writeFile(file, 'replacement')
  await assert.rejects(run('premiere'), /已变更/)
  assert.deepEqual(await readdir(parent), before)
})
