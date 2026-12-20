import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { blank, checkProject, editSnapshot } from '../src/core/document'
import { parseBrief, roughCut } from '../src/core/roughCut'
import { correctPlan } from '../src/core/commands'
import {
  addTurn,
  recentPrompts,
  reconcileTurns,
  resumeAnalysis,
  sessionFor,
  validateSession,
  type Turn,
  type AssistantSession,
} from '../src/core/assistantSession'
import type { Asset, Project } from '../src/core/types'
import { projectText } from '../src/desktop/projectStore'
import { analyzeSilence } from '../src/desktop/silence'
import { clearTranscriptCache } from '../src/desktop/transcription'
import { probe, binary } from '../src/desktop/media'

const a: Asset = {
  id: 'video',
  name: 'A',
  width: 640,
  height: 360,
  duration: 8,
  kind: 'video',
  fps: 30,
  hasAudio: true,
  path: 'A.mp4',
  url: '',
}
const p: Project = { ...blank(), assets: [a], sequence: [a.id] }
test('history is bounded, group addressing is all or nothing, model context stops at a chosen turn', () => {
  let turns: Turn[] = []
  for (let i = 0; i < 50; i++) turns = addTurn(turns, '请求' + i, '反馈', ['op' + i], 'turn' + i)
  assert.equal(turns.length, 40)
  assert.deepEqual(recentPrompts(turns, 'turn30'), ['请求28', '请求29', '请求30'])
  assert.deepEqual(recentPrompts(turns, 'missing'), [])
  assert.deepEqual(recentPrompts(turns), ['请求47', '请求48', '请求49'])
  const huge = addTurn(
    [],
    '字幕',
    '完成',
    Array.from({ length: 3100 }, (_, n) => String(n)),
  )
  assert.deepEqual(huge[0].ids, [])
  validateSession(sessionFor(turns))
  assert.equal(sessionFor([]), undefined)
  const rebuilt = reconcileTurns(turns, [
    {
      id: 'new',
      kind: 'motion',
      start: 0,
      end: 1,
      autoPlan: { id: 'turn49', kind: 'motion' },
      status: 'pending',
    },
  ])
  assert.deepEqual(rebuilt.at(-1)?.ids, ['op49', 'new'])
})

test('saved brief resumes on current sources without partial cue text, and remembers a correction during analysis', () => {
  const brief = parseBrief('剪辑成 8 秒的精华，去掉停顿，加字幕，加转场，加配乐')!
  const change = correctPlan('停一下，背景音乐换成舒缓的，不需要转场了。', p)!
  assert.equal(change.musicMood, '舒缓')
  assert.equal(change.omitTransitions, true)
  const session = sessionFor([], {
    kind: 'brief',
    brief: { ...brief, omitTransitions: change.omitTransitions, musicMood: change.musicMood },
    sequence: ['old-session-id'],
    ranges: undefined,
    cues: [{ id: 'cue', start: 0, end: 1, text: 'private unfinished words' }],
  })
  const serialized = projectText({ ...p, assistant: session })
  assert.doesNotMatch(serialized, /old-session-id|private unfinished words/)
  const doc = { ...p, assistant: JSON.parse(serialized).assistant }
  checkProject(doc)
  const task = resumeAnalysis(doc)
  assert.ok(task?.kind === 'brief')
  assert.equal(task.sequence, p.sequence)
  assert.equal(task.cues, undefined)
  const audio = { ...a, id: 'b', kind: 'audio' as const, name: '舒缓.wav' }
  const edit = {
    ...p,
    assets: [a, { ...audio, id: 'c', name: '轻快.wav' }, audio],
    transcript: [
      { id: 'one', start: 0, end: 4, text: '产品演示开头' },
      { id: 'two', start: 4, end: 8, text: '这段介绍功能' },
    ],
    operations: [{ id: 'split', kind: 'split' as const, status: 'applied' as const, start: 4, end: 4 }],
  }
  const result = roughCut(edit, task.brief)
  assert.equal(
    result.operations.some((o) => o.kind === 'fade'),
    false,
  )
  assert.equal(result.operations.find((o) => o.kind === 'music')?.assetId, 'b')
  assert.equal('assistant' in editSnapshot(doc), false)
})
test('malformed saved tasks or plan tags never cause unintended execution', () => {
  const valid = addTurn([], '请求', '回应', ['target'])
  for (const bad of [
    { turns: valid, task: { kind: 'silence', prompt: '删除全片' } },
    { turns: valid, task: { kind: 'script', language: 'not-a-language' } },
    {
      turns: valid,
      task: { kind: 'script', language: 'en', range: { scope: 'selection', start: 2, end: 1 } },
    },
    { turns: valid, task: { kind: 'model', prompt: 'send' } },
    { turns: valid, task: { kind: 'brief', prompt: '全片音量 20%' } },
    { turns: [...valid, ...valid] },
    { turns: [{ ...valid[0], ids: ['id', 'id'] }] },
  ])
    assert.throws(() => checkProject({ ...p, assistant: bad as AssistantSession }))
  assert.throws(
    () =>
      checkProject({
        ...p,
        operations: [
          {
            id: '01',
            kind: 'cut',
            start: 0,
            end: 1,
            status: 'pending',
            autoPlan: { id: 'plan', kind: 'motion' },
          },
        ],
      }),
    /步骤/,
  )
  for (const task of [
    { kind: 'script', language: 'zh' },
    { kind: 'script', language: 'zh', range: { scope: 'selection', start: 1, end: 2 } },
    { kind: 'silence', prompt: '删除静音' },
  ] as const) {
    const saved = { ...p, assistant: sessionFor([], task) }
    checkProject(saved)
    assert.deepEqual(resumeAnalysis(saved), task)
  }
})
test('silence analysis reuses completed sources across sessions, remaps trims and rejects stale inputs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-gaps-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'sample.mp4'),
    cache = join(dir, 'analysis')
  execFileSync(binary('ffmpeg'), [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=s=64x64:d=4',
    '-f',
    'lavfi',
    '-i',
    'sine=d=4,volume=0:enable=between(t\\,1\\,3)',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    file,
  ])
  const asset = await probe(file)
  const signal = AbortSignal.timeout(30000)
  async function scan(id: string, start: number, expectHit: boolean) {
    const lines: string[] = []
    const ops = await analyzeSilence(
      { ...p, assets: [{ ...asset, id }], sequence: [id], ranges: [{ in: start, out: 4 }] },
      signal,
      cache,
      (s) => lines.push(s),
    )
    assert.equal(ops.length, 1)
    assert.equal(lines[0].includes('复用'), expectHit)
    return ops[0]
  }
  const first = await scan('one', 0, false)
  const second = await scan('two', 0.5, true)
  assert.ok(Math.abs(first.start - second.start - 0.5) < 1e-6)
  assert.notEqual(first.batchId, second.batchId)
  await utimes(file, new Date(1000), new Date(1000))
  await scan('three', 0, false)
  await clearTranscriptCache(cache)
  await scan('four', 0, false)
})
