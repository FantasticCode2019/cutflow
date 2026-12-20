import assert from 'node:assert/strict'
import { copyFileSync, readdirSync } from 'node:fs'
import { link, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse, schema } from '../src/cli/args'
import { execute } from '../src/cli/commands'
import type { preflight } from '../src/cli/delivery'
import { inspectMovies, inspectionTargets } from '../src/cli/inspection'
import { Outputs } from '../src/cli/io'
import { run } from '../src/desktop/media/runtime'

type Inspection = Awaited<ReturnType<typeof inspectMovies>>
type Result = Inspection & ReturnType<typeof preflight> & { inspection: Inspection; directory: string }
const signal = new AbortController().signal
const cli = (...argv: string[]) => withProgress(() => {}, ...argv)
async function withProgress(progress: (v: number | string) => void, ...argv: string[]) {
  const args = parse([...argv, '--json'])
  assert.ok(args.args)
  const out = new Outputs(signal)
  try {
    const result = await execute(args, { signal, out, dry: false, remote: false, progress })
    await out.commit()
    return result as Result
  } finally {
    await out.clean()
  }
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 质检-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const black = join(dir, '开场.mp4')
  const clean = join(dir, '片尾.mp4')
  await run('ffmpeg', [
    '-f',
    'lavfi',
    '-i',
    'color=black:s=160x90:r=24:d=2.5',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=stereo:d=2.5',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    black,
  ])
  await run('ffmpeg', ['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=1', '-c:v', 'libx264', clean])
  return { dir, black, clean, project: join(dir, 'test.cutflow') }
}

test('preflight shares export parameters, catches invalid windows and checks only required offline media', async (t) => {
  const { dir, black, clean, project } = await fixture(t)
  await cli('create', project, black, clean, '--fps', '24')
  const { revision } = await cli(
    'edit',
    project,
    '--steps',
    JSON.stringify([
      { kind: 'caption', start: 0, end: 1, text: '片头' },
      { kind: 'caption', start: 0.25, end: 1.5, text: '正文' },
    ]),
  )
  const original = await readFile(project)
  const report = await cli(
    'preflight',
    project,
    '--if-revision',
    String(revision),
    '--template',
    'shorts',
    '--height',
    '720',
  )
  assert.equal(report.revision, revision)
  assert.equal(report.template, 'shorts')
  assert.equal(report.encoding.fps, 24)
  assert.deepEqual(report.size, { width: 720, height: 1280 })
  assert.ok(report.canExport && report.needsReview)
  assert.ok(report.issues.some((i) => i.kind === 'overlap' && i.start === 0.25))
  await assert.rejects(cli('preflight', project, '--if-revision', '0'), { code: 'CONFLICT' })
  for (const [start, end] of [
    [2, 1],
    [3, 4],
    [0.002, 0.003],
  ]) {
    const bad = await cli('preflight', project, '--start', String(start), '--end', String(end))
    assert.equal(bad.canExport, false)
    assert.ok(bad.issues.some((i) => i.kind === 'selection' && i.blocking))
  }
  await rename(clean, join(dir, 'moved.mp4'))
  const offline = await cli('preflight', project)
  assert.equal(offline.canExport, false)
  assert.ok(offline.issues.some((i) => i.kind === 'offline' && i.start === 2.5))
  const selected = await cli('preflight', project, '--start', '1.5', '--end', '2.5')
  assert.equal(selected.canExport, true)
  assert.equal(selected.needsReview, false)
  assert.deepEqual(selected.selection, [1.5, 2.5])
  await assert.rejects(cli('export', project, '-o', join(dir, 'blocked.mp4')), /离线/)
  await assert.rejects(cli('export', project, '--end', '1', '-o', clean), { code: 'CONFLICT' })
  await assert.rejects(
    cli('export', project, '--end', '1', '--if-revision', '1', '-o', join(dir, 'stale.mp4')),
    { code: 'CONFLICT' },
  )
  await assert.rejects(cli('edit', project, '--steps', '[]'), { code: 'MEDIA_MISSING' })
  const path = join(dir, 'output.mp4')
  const result = await cli(
    'export',
    project,
    '-o',
    path,
    '--start',
    '1.5',
    '--end',
    '2.5',
    '--height',
    '720',
    '--inspect',
  )
  assert.deepEqual(result.inspection.reviewFiles, [path])
  assert.deepEqual(result.inspection, await cli('inspect', path))
  assert.deepEqual(await readFile(project), original)
  assert.ok(!(await readdir(dir)).includes('blocked.mp4'))
})

test('read-only inspection keeps errors and unconfirmed findings in the review list, with exact per-file marks', async (t) => {
  const { dir, black, clean } = await fixture(t)
  const another = join(dir, '另一个开场.mp4')
  // Reading a hard link must work, without weakening guards on output writes.
  await link(black, another)
  const original = await readFile(black)
  const missing = join(dir, 'missing.mp4')
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('inspection must stay local'))
  const { reports, reviewFiles } = await cli('inspect', black, missing, clean)
  assert.deepEqual(reviewFiles, [black, missing])
  const first = reports[0]
  assert.ok('issues' in first)
  assert.deepEqual(first.issues.map((i) => i.kind).sort(), ['black', 'silence'])
  assert.ok('error' in reports[1])
  assert.ok('hasAudio' in reports[2] && !reports[2].hasAudio)
  const marks = first.issues.map((i) => ({ ...i, file: black }))
  const markFile = join(dir, '确认.json')
  await writeFile(markFile, JSON.stringify(marks))
  const review = await cli('inspect', black, another, '--intentional', '@' + markFile)
  assert.deepEqual(review.reviewFiles, [another])
  const confirmed = review.reports[0]
  assert.ok('issues' in confirmed && confirmed.issues.every((i) => i.intentional))
  const rescan = await cli('inspect', black)
  assert.deepEqual(rescan.reviewFiles, [black])
  const part = await cli('inspect', black, '--intentional', JSON.stringify(first.issues.slice(0, 1)))
  assert.deepEqual(part.reviewFiles, [black])
  await assert.rejects(cli('inspect', black, another, '--intentional', JSON.stringify(first.issues)), {
    code: 'USAGE',
    path: 'intentional[0].file',
  })
  for (const wrong of [
    { ...marks[0], file: another },
    { ...marks[0], end: marks[0].end + 0.01 },
    { ...marks[0], kind: 'freeze' },
    { ...marks[0], kind: 'peak' },
  ])
    await assert.rejects(cli('inspect', black, '--intentional', JSON.stringify([wrong])), { code: 'USAGE' })
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(await readFile(black), original)
  assert.deepEqual(
    (await readdir(dir)).sort(),
    ['开场.mp4', '片尾.mp4', '另一个开场.mp4', '确认.json'].sort(),
  )
})

test('batch --inspect includes just the published members, not other files in the target folder', async (t) => {
  const { dir, black, clean, project } = await fixture(t)
  await cli('create', project, black, clean)
  const result = await cli('batch', project, '-o', dir, '--height', '720', '--inspect')
  const files = (await readdir(result.directory)).sort().map((name) => join(result.directory, name))
  assert.equal(files.length, 2)
  assert.deepEqual(result.inspection, await cli('inspect', ...files))
  assert.deepEqual(result.inspection.reviewFiles, [files[0]])
})

test('batch --inspect flags a published file replaced during a later render and continues the batch', async (t) => {
  const { dir, black, clean, project } = await fixture(t)
  await cli('create', project, black, clean)
  let replaced: string | undefined
  const result = await withProgress(
    (v) => {
      // Rendering takes the first 80% of progress. Replace the black movie
      // while the second movie is still being rendered, before inspection.
      if (replaced || typeof v !== 'number' || v <= 0.4 || v > 0.8) return
      const folder = readdirSync(dir).find((name) => name.startsWith('Cutflow-'))
      assert.ok(folder)
      replaced = join(dir, folder, '001-开场.mp4')
      copyFileSync(clean, replaced)
    },
    'batch',
    project,
    '-o',
    dir,
    '--height',
    '720',
    '--inspect',
  )
  assert.ok(replaced)
  const [first, second] = result.inspection.reports
  assert.ok('error' in first && first.error)
  assert.deepEqual(result.inspection.reviewFiles, [replaced])
  assert.equal(second.needsReview, false)
})

test('quality options are discoverable and invalid requests or cancellations do not start later scans', async () => {
  const commands = schema().commands
  assert.ok(
    commands
      .find((c) => c.id === 'export')
      ?.options.some((o) => o.name === 'inspect' && o.type === 'boolean'),
  )
  assert.ok(
    commands
      .find((c) => c.id === 'inspect')
      ?.options.some((o) => o.name === 'intentional' && o.type === 'value'),
  )
  assert.throws(() => parse(['inspect', 'clip.mp4', '-o', 'copy.mp4']), /不支持/)
  assert.throws(() => parse(['preflight', 'test.cutflow', '--allow-remote']), /不支持/)
  await assert.rejects(cli('inspect', '//host/clip.mp4'), { code: 'USAGE' })
  await assert.rejects(cli('inspect', 'a.mp4', 'a.mp4'), { code: 'USAGE' })
  await assert.rejects(
    inspectMovies(inspectionTargets(['one.mp4', 'two.mp4']), AbortSignal.abort(Error('stopped')), () =>
      assert.fail(),
    ),
    /stopped/,
  )
})
