import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parse } from '../src/cli/args'
import { execute } from '../src/cli/commands'
import { Outputs } from '../src/cli/io'
import { ingest, load } from '../src/cli/projects'
import { blank, serialize } from '../src/core/document'
import { defaults } from '../src/core/effects'
import { auditionRange, makeProposal, openProposal, previewProposal } from '../src/core/proposal'
import { captionOps } from '../src/core/transcript'
import type { Operation, Project } from '../src/core/types'

const signal = new AbortController().signal
async function cli(...argv: string[]) {
  const args = parse(argv)
  if (!args.args) throw Error('missing command')
  const out = new Outputs(signal)
  try {
    const result = await execute(args, {
      signal,
      out,
      dry: args.flag('dry-run'),
      remote: args.flag('allow-remote'),
      progress: () => {},
    })
    await out.commit()
    return result as {
      file: string
      digest: string
      applied: boolean
      revision: number
      before: { duration: number }
      after: { duration: number }
      steps: { index: number; selected: boolean; kind: string; op?: Operation }[]
    }
  } finally {
    await out.clean()
  }
}

const cues = [
  { id: 'hello', text: '您好', start: 0, end: 1 },
  { id: 'demo', text: '点击演示', start: 1, end: 3 },
  { id: 'end', text: '谢谢', start: 3, end: 4 },
]
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-proposals-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, '原工程.cutflow')
  const proposal = join(dir, '待审.json')
  const copy = join(dir, '另存.cutflow')
  const assets = await ingest([resolve('samples/veo_sea.mp4')], signal)
  const p: Project = {
    ...blank(),
    assets,
    sequence: [assets[0].id],
    ranges: [{ in: 0, out: 4 }],
    revision: 7,
    transcript: cues,
    operations: [{ kind: 'split', id: 'later', status: 'pending', start: 2, end: 2 }],
  }
  const original = serialize(p)
  await writeFile(file, original)
  return { p, file, proposal, copy, original }
}

test('proposal auditions follow the output clock on each side of a deletion and retime', async (t) => {
  const { p } = await fixture(t)
  const op: Operation = { id: 'trim', kind: 'cut', start: 1, end: 3, status: 'applied' }
  const speed: Operation = { id: 'speed', kind: 'speed', start: 0, end: 1, value: 2, status: 'applied' }
  const review = previewProposal(p, [
    { kind: 'operation', before: 0, op },
    { kind: 'operation', before: 0, op: speed },
  ])
  assert.deepEqual(auditionRange(review.currentTimeline, op), [0, 4])
  assert.deepEqual(auditionRange(review.nextTimeline, op), [0, 1.5])
  assert.deepEqual(auditionRange({ ...review.currentTimeline, duration: 25 }), [0, 12])
})

test('plan can be saved without mutating the project, reviewed offline, applied selectively and undone', async (t) => {
  const { file, proposal, original, p } = await fixture(t)
  const env = { ...process.env }
  t.after(() => {
    process.env = env
  })
  process.env.CUTFLOW_LLM_URL = 'https://llm.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'mock'
  delete process.env.CUTFLOW_LLM_KEY
  const fetch = t.mock.method(globalThis, 'fetch', () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              operations: [
                { kind: 'volume', start: 0, end: 1, value: 0.4 },
                { kind: 'caption', start: 1, end: 2, text: '继续' },
                { kind: 'speed', start: 2, end: 4, value: 2 },
              ],
            }),
          },
        },
      ],
    }),
  )
  const plan = ['plan', file, '--prompt', '加速结尾，降低开头音量并加字幕', '--proposal', proposal]
  await assert.rejects(cli(...plan), { code: 'REMOTE_DENIED' })
  await assert.rejects(cli(...plan, '--allow-remote', '--dry-run'), { code: 'USAGE' })
  const report = await cli(...plan, '--allow-remote')
  assert.equal(report.applied, false)
  assert.equal(report.revision, 7)
  assert.equal(report.before.duration, 4)
  assert.equal(report.after.duration, 3)
  assert.match(report.digest, /^[0-9a-f]{64}$/)
  assert.equal(await readFile(file, 'utf8'), original)
  await assert.rejects(cli(...plan, '--allow-remote'), { code: 'CONFLICT' })
  const review = ['review', file, '--proposal', proposal, '--select', '1,3', '--digest', report.digest]
  const preview = await cli(...review)
  assert.deepEqual(
    preview.steps.map((s) => [s.index, s.selected]),
    [
      [1, true],
      [2, false],
      [3, true],
    ],
  )
  assert.equal(await readFile(file, 'utf8'), original)
  const applied = await cli(...review, '--apply')
  assert.equal(applied.applied, true)
  assert.equal(applied.revision, 8)
  const { project, history } = await load(file, signal)
  assert.deepEqual(
    project.operations.map((op) => op.kind),
    ['volume', 'speed', 'split'],
  )
  assert.deepEqual(project.operations.at(-1), p.operations[0])
  assert.equal(history.length, 1)
  await assert.rejects(cli(...review, '--apply'), { code: 'CONFLICT' })
  await cli('undo', file)
  assert.deepEqual((await load(file, signal)).project.operations, p.operations)
  assert.equal(fetch.mock.callCount(), 1)
})

test('local rough proposal checks path, revision, content, digest and selection before publishing a new file', async (t) => {
  const { file, proposal, copy, p, original } = await fixture(t)
  const report = await cli(
    'rough',
    file,
    '--prompt',
    '剪辑成 2 秒的产品演示，加字幕',
    '--local',
    '--proposal',
    proposal,
  )
  assert.equal(report.after.duration, 2)
  const review = ['review', file, '--proposal', proposal]
  for (const select of ['-2', '0', '3-1', '1,', '1,1', '1,2-3,3', '1-999999999999', '1.5'])
    await assert.rejects(cli(...review, '--select', select, '--apply'), { code: 'USAGE' })
  await assert.rejects(cli(...review, '-o', copy), { code: 'USAGE' })
  await assert.rejects(cli(...review, '--digest', 'a'.repeat(64), '--apply'), { code: 'CONFLICT' })
  const approved = await cli(...review, '--select', '1-2', '--apply', '-o', copy)
  assert.equal(approved.revision, 8)
  assert.equal((await load(copy, signal)).project.operations.length, p.operations.length + 2)
  assert.equal(await readFile(file, 'utf8'), original)
  await writeFile(copy, original)
  await assert.rejects(cli('review', copy, '--proposal', proposal, '--apply'), { code: 'CONFLICT' })
  const raw = await readFile(proposal, 'utf8')
  assert(!raw.includes(p.assets[0].path))
  const value = JSON.parse(raw)
  value.steps.at(-1).op.text = '未经审核的内容'
  await writeFile(proposal, JSON.stringify(value))
  await assert.rejects(cli(...review, '--apply', '--select', '1'), { code: 'CONFLICT' })
  await writeFile(proposal, raw)
  const changed = serialize({ ...p, ratio: '9:16' })
  await writeFile(file, changed)
  await assert.rejects(cli(...review, '--apply'), { code: 'CONFLICT' })
  assert.equal(await readFile(file, 'utf8'), changed)
})

test('desktop rebinds media, enforces locks and validates linked transcript, music and transition dependencies', async (t) => {
  const { p, file } = await fixture(t)
  p.transcript = undefined
  p.assets.push({ ...p.assets[0], id: 'music', kind: 'audio', path: 'private.mp3' })
  const added: Operation[] = [
    { kind: 'music', start: 0, end: 4, id: 'track', status: 'applied', assetId: 'music' },
    {
      kind: 'effect',
      effect: 'duck',
      params: defaults('duck'),
      start: 0,
      end: 4,
      id: 'mix',
      status: 'applied',
    },
    { kind: 'split', id: 'at', start: 2, end: 2, status: 'applied' },
    {
      kind: 'effect',
      effect: 'transition',
      params: { style: 'fade', duration: 0.4 },
      start: 0,
      end: 4,
      id: 'fade',
      status: 'applied',
    },
    ...captionOps(cues),
  ]
  const next: Project = { ...p, transcript: cues, ratio: '9:16', operations: [...added, ...p.operations] }
  const origin = { file, version: 'original' }
  const saved = await makeProposal(p, next, 'rough', origin)
  const desktop = {
    ...p,
    assets: p.assets.map((a, i) => ({ ...a, id: 'desktop' + i })),
    sequence: ['desktop0'],
  }
  const { steps } = await openProposal(desktop, JSON.parse(JSON.stringify(saved)), origin)
  const result = previewProposal(desktop, steps, new Set([1, 2, 3, 4, 7]))
  assert.equal(result.next.operations[0].assetId, 'desktop1')
  assert.equal(result.next.operations[2].kind, 'caption')
  assert.equal(result.next.ratio, '9:16')
  assert.throws(() => previewProposal(desktop, steps, new Set([7])), /逐字稿/)
  assert.throws(() => previewProposal(desktop, steps, new Set([4])), /配乐/)
  assert.throws(() => previewProposal(desktop, steps, new Set([6])), /切点/)
  assert.throws(() => previewProposal({ ...desktop, trackLocks: ['video'] }, steps, new Set([1])), /已锁定/)
  await assert.rejects(openProposal({ ...desktop, revision: 8 }, saved, origin), /工程或素材/)
  await assert.rejects(openProposal({ ...desktop, trackLocks: ['effect'] }, saved, origin), /工程或素材/)
  await assert.rejects(
    openProposal({ ...desktop, assets: desktop.assets.slice().reverse() }, saved, origin),
    /工程或素材/,
  )
  await assert.rejects(makeProposal(p, { ...p, operations: [] }, 'plan', origin), /替换/)
})

test('a substituted proposal cannot use the approved digest or smuggle invalid steps into the project', async (t) => {
  const { p, file } = await fixture(t)
  const origin = { file, version: 'source' }
  const op: Operation = { kind: 'cut', start: 0, end: 1, id: 'first', status: 'applied' }
  const make = (added: Operation) =>
    makeProposal(p, { ...p, operations: [added, ...structuredClone(p.operations)] }, 'plan', origin)
  const original = await make(op)
  const other = await make({ ...op, end: 2 })
  await assert.rejects(openProposal(p, other, origin, original.digest), /摘要/)
  await assert.rejects(openProposal(p, original, { file, version: 'replaced' }), /工程或素材/)
  await assert.rejects(openProposal(p, await make({ ...op, status: 'pending' }), origin), /状态/)
  await assert.rejects(openProposal(p, await make({ ...op, id: p.operations[0].id }), origin), /重复/)
  await assert.rejects(openProposal(p, await make({ ...op, end: 10 }), origin), /时间超出/)
  await assert.rejects(openProposal(p, await make({ ...op, end: 4 }), origin), /保留/)
  await assert.rejects(openProposal(p, await make(Object.assign({ path: 'other.mp4' }, op)), origin), /字段/)
  await assert.rejects(openProposal(p, { ...original, overwrite: true }, origin), /格式/)
  await assert.rejects(makeProposal(p, structuredClone(p), 'plan', origin), /没有可审阅/)
})

test('offline sticker proposals replace in place and undo restores the exact asset roles', async (t) => {
  const { file, proposal, original, p } = await fixture(t)
  const created = await cli(
    'plan',
    file,
    '--local',
    '--prompt',
    '第1到4秒右上角放一个跳动的爱心',
    '--proposal',
    proposal,
  )
  assert.equal(await readFile(file, 'utf8'), original)
  const sealed = await readFile(proposal, 'utf8')
  assert.match(sealed, /builtin:heart:/)
  assert.doesNotMatch(sealed, /\.gif|\.mp4|\/Users\//)
  await cli('review', file, '--proposal', proposal, '--apply', '--digest', created.digest)
  const added = (await load(file, signal)).project
  assert.equal(added.assets.length, 2)
  assert.equal(added.operations[1].status, 'pending')
  const id = added.operations[0].id
  const packaged = await cli('package', file, '--scope', 'current', '-o', join(file, '..'))
  const move = await cli(
    'plan',
    packaged.file,
    '--local',
    '--prompt',
    '把爱心移到左下角',
    '--proposal',
    proposal + '.move.json',
  )
  assert.equal(move.steps[0].op?.id, id)
  assert.equal(move.steps[0].op?.layer?.x, 18)
  const change = proposal + '.json'
  await cli(
    'plan',
    file,
    '--local',
    '--sticker',
    id,
    '--prompt',
    '把刚才的爱心换成星星，移到左下角',
    '--proposal',
    change,
  )
  assert.equal(JSON.parse(await readFile(change, 'utf8')).steps[0].replace, true)
  await cli('review', file, '--proposal', change, '--apply')
  const changed = (await load(file, signal)).project
  assert.equal(changed.operations.length, 2)
  assert.equal(changed.operations[0].id, id)
  assert.equal(changed.operations[0].layer?.x, 18)
  assert.notEqual(changed.operations[0].assetId, added.operations[0].assetId)
  await cli('undo', file)
  assert.deepEqual((await load(file, signal)).project.operations, added.operations)
  await cli('undo', file)
  const cleared = (await load(file, signal)).project
  assert.deepEqual(cleared.operations, p.operations)
  assert.equal(cleared.assets.length, 1)
  assert.equal(cleared.mediaRoles, undefined)
})

test('selecting one proposed sticker adds only its asset, preserving the planned track', async (t) => {
  const { file, proposal, copy, original } = await fixture(t)
  const env = { ...process.env }
  t.after(() => {
    process.env = env
  })
  process.env.CUTFLOW_LLM_URL = 'https://sticker.invalid/v1'
  process.env.CUTFLOW_LLM_MODEL = 'fixture'
  delete process.env.CUTFLOW_LLM_KEY
  t.mock.method(globalThis, 'fetch', () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              operations: [
                { kind: 'sticker', assetId: 'builtin:heart', start: 0, end: 3 },
                { kind: 'sticker', assetId: 'builtin:star', start: 1, end: 4, intro: '弹入' },
              ],
            }),
          },
        },
      ],
    }),
  )
  const result = await cli('plan', file, '--prompt', '放两个贴纸', '--allow-remote', '--proposal', proposal)
  assert.equal(result.steps.length, 2)
  await cli('review', file, '--proposal', proposal, '--apply', '--select', '2', '-o', copy)
  const applied = (await load(copy, signal)).project
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal(applied.assets.length, 2)
  assert.equal(applied.assets[1].name, 'star.png')
  assert.equal(applied.operations[0].assetId, applied.assets[1].id)
  assert.equal(applied.operations[0].layer?.track, 2)
  assert.ok(applied.operations[0].layer?.keys?.length)
})
