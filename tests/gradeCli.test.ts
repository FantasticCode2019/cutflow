import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse } from '../src/cli/args'
import { execute } from '../src/cli/commands'
import { Outputs } from '../src/cli/io'
import { jobsCommand } from '../src/cli/jobs'
import { load } from '../src/cli/projects'
import { defaultGrade, type Grade } from '../src/core/grade'
import type { Operation } from '../src/core/types'
import { run } from '../src/desktop/media/runtime'

const signal = new AbortController().signal
async function cli(...argv: string[]) {
  const args = parse(argv)
  if (!args.args) throw Error('missing command')
  const out = new Outputs(signal)
  try {
    const dispatch = args.command === 'workflow' ? jobsCommand : execute
    const result = await dispatch(args, {
      signal,
      out,
      remote: false,
      dry: args.flag('dry-run'),
      progress: () => {},
    })
    await out.commit()
    return result as {
      applied: boolean
      revision: number
      steps: Operation[]
      params: { reference: number; referenceTime: number; clips: number[]; grades: Grade[]; source: string }
      targets: { clip: number; time: number; replaces?: string }[]
    }
  } finally {
    await out.clean()
  }
}
const edit = (file: string, steps: unknown[], ...args: string[]) =>
  cli('edit', file, '--steps', JSON.stringify(steps), ...args)
const match = (file: string, params: unknown, ...args: string[]) =>
  cli(
    'creative',
    file,
    'grade',
    '--params',
    typeof params === 'string' ? params : JSON.stringify(params),
    ...args,
  )
const grades = async (file: string) =>
  (await load(file, signal)).project.operations.filter((op) => op.effect === 'grade')

async function staging(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-grade-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('CLI matches retimed shots locally, binds review to the edit, and exports the adjusted shots', async (t) => {
  const dir = await staging(t)
  const video = join(dir, 'private.mp4')
  const file = join(dir, '原片.cutflow')
  const copy = join(dir, '调色.cutflow')
  const plan = join(dir, '审阅.json')
  const movie = join(dir, '成片.mp4')
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('grade matching must stay local'))
  // One second each of middle grey, dark grey, light grey. Speed and trim
  // deliberately put the sampling clock out of sync with the source.
  await run('ffmpeg', [
    ...['808080', '505050', 'b0b0b0'].flatMap((rgb) => [
      '-f',
      'lavfi',
      '-i',
      'color=0x' + rgb + ':s=160x90:r=24:d=1',
    ]),
    '-filter_complex',
    '[0:v][1:v][2:v]concat=n=3:v=1:a=0',
    '-c:v',
    'libx264',
    '-g',
    '1',
    video,
  ])
  await cli('create', file, video, '--fps', '24', '--ratio', '16:9')
  const { revision } = await edit(file, [
    { kind: 'cut', start: 0, end: 0.25 },
    { kind: 'speed', start: 1, end: 2, value: 2 },
    { kind: 'grade', clips: [2], params: { temperature: 60 } },
  ])
  const before = await grades(file)
  const original = await readFile(file, 'utf8')
  const input = { reference: 1, referenceTime: 0.24, clips: [3, 2] }
  await assert.rejects(match(file, input, '--apply'), /请先检查/)
  await assert.rejects(match(file, { ...input, referenceTime: 0.75 }), /referenceTime/)
  await assert.rejects(match(file, { ...input, clips: [1] }), /参考镜头/)
  const { applied, revision: reviewed, params, targets } = await match(file, input)
  assert.equal(applied, false)
  assert.equal(reviewed, revision)
  assert.equal(params.reference, 1)
  assert.equal(params.referenceTime, 5 / 24)
  assert.deepEqual(params.clips, [2, 3])
  assert.deepEqual(
    targets.map(({ clip, time }) => [clip, time]),
    [
      [2, 23 / 24],
      [3, 41 / 24],
    ],
  )
  assert.equal(targets[0].replaces, before[0].id)
  assert.equal(targets[1].replaces, undefined)
  assert.match(params.source, /^[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(params), /private|base64|\.mp4|\.cutflow/)
  assert.ok(params.grades[0].master50 > 50)
  assert.ok(params.grades[1].master50 < 50)
  assert.ok(Math.abs(params.grades[0].temperature) < 4, 'the old warm grade must be bypassed when sampling')
  for (const change of [{ referenceTime: 0.4 }, { clips: [3, 2] }, { source: '0'.repeat(64) }]) {
    await assert.rejects(match(file, { ...params, ...change }, '--apply'), { code: 'CONFLICT' })
  }
  for (const invalid of [[], [{}], [{}, params.grades[1]], [params.grades[0], { mix: 101 }]]) {
    await assert.rejects(match(file, { ...params, grades: invalid }, '--apply'), { code: 'USAGE' })
  }
  assert.equal(await readFile(file, 'utf8'), original)

  params.grades[0].mix = 65
  params.grades[1].blueSat = 7
  await writeFile(plan, JSON.stringify(params))
  const saved = await match(file, '@' + plan, '--apply', '--if-revision', String(revision), '-o', copy)
  assert.equal(saved.applied, true)
  assert.equal(saved.revision, revision + 1)
  const adjusted = await grades(copy)
  assert.equal(adjusted[0].id, before[0].id)
  assert.deepEqual(
    adjusted.map((op) => [op.start, op.end]),
    [
      [1, 2],
      [2, 3],
    ],
  )
  assert.deepEqual(
    adjusted.map((op) => op.params),
    params.grades,
  )

  await cli('export', copy, '--height', '720', '--fps', '24', '-o', movie)
  const pixels = await run('ffmpeg', [
    '-i',
    movie,
    '-vf',
    'scale=2:2,format=rgb24',
    '-f',
    'rawvideo',
    'pipe:1',
  ])
  assert.equal(pixels.length, 54 * 12)
  const [reference, dark, bright] = [5, 23, 41].map((frame) => pixels[frame * 12])
  assert.ok(reference > 122 && reference < 134, 'reference should remain middle grey: ' + reference)
  assert.ok(dark > 86 && dark < 120, 'dark grey should brighten toward the reference: ' + dark)
  assert.ok(bright > 136 && bright < 170, 'light grey should darken toward the reference: ' + bright)

  await cli('undo', copy)
  assert.deepEqual(await grades(copy), before)
  await assert.rejects(match(copy, params, '--apply'), { code: 'CONFLICT' })
  const workflow = join(dir, '批量.json')
  const batch = join(dir, '批量.cutflow')
  async function processBatch(review: unknown) {
    const tasks = [{ task: 'creative', kind: 'grade', params: review }]
    await writeFile(workflow, JSON.stringify({ jobs: [{ source: file, project: batch, tasks }] }))
    return cli('workflow', 'run', workflow)
  }
  await assert.rejects(processBatch(input), /已审阅/)
  await assert.rejects(processBatch({ ...params, grades: [] }), /已审阅/)
  assert.equal(existsSync(batch), false)
  await processBatch(params)
  assert.deepEqual(
    (await grades(batch)).map((op) => op.params),
    params.grades,
  )
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal(fetch.mock.callCount(), 0)
})

test('CLI edits whole clips atomically, validates parameters and requires an explicit null to clear', async (t) => {
  const dir = await staging(t)
  const file = join(dir, '片段.cutflow')
  await cli('create', file, 'samples/veo_sea.mp4')
  await edit(file, [{ kind: 'split', start: 2 }])
  const step = { kind: 'grade', clips: [2, 1], params: { temperature: -20, master50: 54, redSat: 9 } }
  const expected = { ...defaultGrade(), ...step.params }
  const preview = await edit(file, [step], '--dry-run')
  assert.deepEqual(
    preview.steps.filter((op) => op.effect === 'grade').map((op) => op.params),
    [expected, expected],
  )
  assert.deepEqual(await grades(file), [])
  await edit(file, [step])
  const before = await grades(file)
  assert.deepEqual(
    before.map((op) => op.start),
    [0, 2],
  )
  const original = await readFile(file, 'utf8')
  const clear = { kind: 'grade', clips: [1], params: null }
  for (const params of [undefined, {}, [], { bad: 1 }, { tint: '10' }, { greenHue: 61 }]) {
    await assert.rejects(edit(file, [clear, { ...step, params }]), { code: 'USAGE' })
  }
  for (const clips of [[], [0], [1, 1], [1.5], [3]]) {
    await assert.rejects(edit(file, [{ ...step, clips }]), /clips/)
  }
  await assert.rejects(edit(file, [{ kind: 'effect', effect: 'grade', start: 0, end: 1 }]), /调色参数/)
  assert.equal(await readFile(file, 'utf8'), original)
  await edit(file, [clear])
  assert.deepEqual(await grades(file), [before[1]])
  await assert.rejects(edit(file, [clear]), /没有可移除/)
  await cli('settings', file, '--locks', 'effect')
  await assert.rejects(edit(file, [step]), /效果轨已锁定/)
  await assert.rejects(match(file, { reference: 1, clips: [2] }), /效果轨已锁定/)
  assert.deepEqual(await grades(file), [before[1]])
})
