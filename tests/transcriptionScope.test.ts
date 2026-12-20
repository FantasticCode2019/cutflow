import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { assist } from '../src/cli/assistant'
import { defaultCaptionStyle } from '../src/core/captionStyle'
import { blank, checkProject } from '../src/core/document'
import { appendEdit, openHistory, restoreEdit } from '../src/core/editorHistory'
import { captionOps } from '../src/core/transcript'
import { reviewSelection } from '../src/core/transcriptionScope'
import type { Project } from '../src/core/types'
import { binary, probe } from '../src/desktop/media'
import { transcribeTimeline } from '../src/desktop/transcription'

const signal = () => AbortSignal.timeout(30_000)
const quiet = () => {}
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 范围-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const saved = { ...process.env }
  t.after(() => {
    process.env = saved
  })
  delete process.env.CUTFLOW_WHISPER_MODEL
  delete process.env.CUTFLOW_ASR_KEY
  process.env.CUTFLOW_ASR_URL = 'https://asr.invalid/v1'
  const path = join(dir, 'private.mov')
  // File second n contains the constant sample (n + 1) / 10. Inspect all
  // uploaded samples, including the first and last, rather than only the size.
  execFileSync(binary('ffmpeg'), [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=s=32x32:r=10:d=8',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=(1+floor(t))/10:s=48000:d=8',
    '-c:a',
    'pcm_s16le',
    '-c:v',
    'mpeg4',
    path,
  ])
  const asset = await probe(path)
  const p: Project = {
    ...blank(),
    assets: [asset],
    sequence: [asset.id, asset.id],
    ranges: [
      { in: 1, out: 7 },
      { in: 1, out: 7 },
    ],
    operations: [
      { id: 'a', kind: 'cut', start: 1, end: 2, status: 'applied' },
      { id: 'b', kind: 'volume', value: 0, start: 3, end: 4, status: 'applied' },
      { id: 'c', kind: 'speed', value: 2, start: 4, end: 6, status: 'applied' },
      { id: 'd', kind: 'cut', start: 6, end: 10, status: 'applied' },
    ],
  }
  const payloads: Buffer[] = []
  const sends = t.mock.method(globalThis, 'fetch', async (_: URL, init: RequestInit) => {
    const file = (init.body as FormData).get('file') as File
    const wav = Buffer.from(await file.arrayBuffer())
    assert.ok(!wav.includes('private'))
    assert.equal(wav.readUInt32LE(24), 16000)
    const samples = wav.subarray(wav.indexOf('data') + 8)
    payloads.push(samples)
    return Response.json({
      segments: [{ start: 0, end: samples.length / 32000, text: '段' + payloads.length }],
    })
  })
  return { p, payloads, sends, dir }
}
function verify(pcm: Buffer, seconds: number, level: number) {
  assert.equal(pcm.length, seconds * 32000)
  for (let i = 0; i < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i) / 32768
    if (Math.abs(sample - level) > 0.001)
      assert.fail('Unexpected sample ' + sample + ' at ' + i / 2 + ', expected ' + level)
  }
}
test('remote default sends only audible main clips, de-duplicates repeats and restores speed on the output clock', async (t) => {
  const { p, payloads, sends } = await fixture(t)
  await assert.rejects(assist(p, 'transcribe', {}, signal(), false, quiet), {
    code: 'REMOTE_DENIED',
    exit: 4,
    message: /仅成片.*4\.000 秒.*3 段/,
  })
  await assert.rejects(assist(p, 'transcribe', { scope: 'full' }, signal(), false, quiet), {
    code: 'REMOTE_DENIED',
    message: /整轨.*已剪掉.*8\.000 秒/,
  })
  assert.equal(sends.mock.callCount(), 0)
  const next = await assist(p, 'transcribe', {}, signal(), true, quiet)
  assert.equal(payloads.length, 3)
  verify(payloads[0], 1, 0.2)
  verify(payloads[1], 1, 0.4)
  // Resampling mixes a few samples at the internal 0.6 -> 0.7 jump.
  assert.equal(payloads[2].length, 64000)
  verify(payloads[2].subarray(0, 31968), 15984 / 16000, 0.6)
  verify(payloads[2].subarray(32032), 15984 / 16000, 0.7)
  assert.deepEqual(
    next.transcript?.map((c) => [c.start, c.end, c.text]),
    [
      [0, 1, '段1'],
      [2, 3, '段2'],
      [4, 6, '段3'],
      [10, 12, '段3'],
    ],
  )
  assert.deepEqual(
    checkProject(next).captions.map((c) => [c.start, c.end]),
    [
      [0, 1],
      [1, 2],
      [3, 4],
      [4, 6],
    ],
  )
})

test('selection splits partial repeats once per distinct audio interval and preserves unrelated caption IDs and translations', async (t) => {
  const { p, payloads } = await fixture(t)
  p.transcript = [
    { id: 'outside', start: 0, end: 1, text: '原文', speaker: '主持人', translations: { en: 'Hello' } },
    { id: 'inside', start: 4.5, end: 5, text: '旧句', translations: { en: 'Previous' } },
    { id: 'after', start: 11, end: 12, text: '后续' },
  ]
  p.subtitleLibrary = { target: 'en', layout: 'source-first', unmatched: {} }
  const linked = captionOps(p.transcript)
  linked[0].text = '原文\nHello'
  linked[2].status = 'disabled'
  p.operations.push(...linked, {
    id: 'manual',
    kind: 'caption',
    start: 4.5,
    end: 5,
    text: '手工',
    status: 'applied',
  })
  const before = structuredClone(p)
  const range = { scope: 'selection', start: 3.25, end: 5 }
  await assert.rejects(assist(p, 'transcribe', range, signal(), false, quiet), {
    code: 'REMOTE_DENIED',
    message: /仅成片选区 3.25 至 5 秒.*2\.000 秒/,
  })
  const next = await assist(p, 'transcribe', range, signal(), true, quiet)
  assert.deepEqual(p, before)
  assert.equal(payloads.length, 3)
  verify(payloads[0], 0.5, 0.6)
  verify(payloads[1], 0.5, 0.6)
  verify(payloads[2], 1, 0.7)
  assert.deepEqual(
    next.transcript?.slice(1, -1).map((c) => [c.start, c.end, c.text]),
    [
      [4.5, 5, '段2'],
      [5, 6, '段3'],
      [10, 10.5, '段1'],
      [10.5, 11, '段2'],
    ],
  )
  assert.deepEqual(next.transcript?.[0], p.transcript[0])
  assert.deepEqual(next.transcript?.at(-1), p.transcript[2])
  assert.ok(next.operations.includes(linked[0]) && next.operations.includes(linked[2]))
  assert.ok(next.operations.some((o) => o.id === 'manual'))
  assert.equal(next.subtitleLibrary?.layout, 'source-first')
  assert.equal(next.subtitleLibrary?.unmatched.en?.[0].text, 'Previous')
  assert.deepEqual(
    checkProject(next)
      .captions.filter((c) => c.text.startsWith('段'))
      .map((c) => [c.start, c.end]),
    [
      [3.25, 3.5],
      [3.5, 4],
      [4, 4.5],
      [4.5, 5],
    ],
  )
})

test('selection covers both sides of an overlapping transition on their own clocks', async (t) => {
  const { p, payloads } = await fixture(t)
  p.ranges = [
    { in: 1, out: 3 },
    { in: 4, out: 6 },
  ]
  p.operations = [
    {
      id: 'xfade',
      kind: 'effect',
      effect: 'transition',
      start: 0,
      end: 4,
      status: 'applied',
      params: { style: 'fade', duration: 0.5 },
    },
  ]
  const result = await assist(
    p,
    'transcribe',
    { scope: 'selection', start: 1.625, end: 1.875 },
    signal(),
    true,
    quiet,
  )
  assert.equal(payloads.length, 2)
  verify(payloads[0], 0.25, 0.3)
  verify(payloads[1], 0.25, 0.5)
  assert.deepEqual(
    checkProject(result).captions.map((c) => [c.start, c.end]),
    [
      [1.625, 1.875],
      [1.625, 1.875],
    ],
  )
})

test(
  'local Whisper receives only the selected file samples and never asks to upload',
  { skip: process.platform === 'win32' && 'fixture uses a POSIX shebang' },
  async (t) => {
    const { p, dir, sends } = await fixture(t)
    const cli = join(dir, 'mock whisper')
    const wav = join(dir, 'input.wav')
    await writeFile(
      cli,
      `#!/usr/bin/env node
      const fs = require('node:fs')
      const arg = name => process.argv[process.argv.indexOf(name) + 1]
      fs.copyFileSync(arg('-f'), ${JSON.stringify(wav)})
      fs.writeFileSync(arg('-of') + '.srt', '1\\n00:00:00,000 --> 00:00:02,000\\nNew\\n')
      `,
      { mode: 0o700 },
    )
    process.env.CUTFLOW_WHISPER_BIN = cli
    process.env.CUTFLOW_WHISPER_MODEL = join(dir, 'weights.bin')
    await writeFile(process.env.CUTFLOW_WHISPER_MODEL, 'model')
    const scope = { scope: 'selection', start: 3.25, end: 3.5 } as const
    const cues = await transcribeTimeline(p, 'en', signal(), quiet, dir, scope, () =>
      assert.fail('Local recognition requested upload approval'),
    )
    const buffer = await readFile(wav)
    verify(buffer.subarray(buffer.indexOf('data') + 8), 0.5, 0.6)
    assert.equal(sends.mock.callCount(), 0)
    assert.deepEqual(
      cues.map((c) => [c.text, c.start, c.end]),
      [['New', 4.5, 5]],
    )
  },
)

test('selection preview flags both crossing edges, preserves untouched data and undoes as one edit', async (t) => {
  const { p } = await fixture(t)
  const scope = { scope: 'selection', start: 3.25, end: 3.75 } as const
  p.transcript = [
    {
      id: 'previous',
      start: 4,
      end: 4.5,
      text: '校对',
      speaker: '甲',
      translations: { en: 'Checked', ja: '確認' },
      words: [{ text: '校对', start: 0, end: 0.4 }],
    },
    { id: 'left', start: 4.25, end: 4.75, text: '跨起点', translations: { en: 'Before' } },
    { id: 'same', start: 4.75, end: 5.25, text: '保留', translations: { en: 'Keep' } },
    { id: 'right', start: 5.25, end: 5.75, text: '跨终点' },
    { id: 'next', start: 5.5, end: 6, text: '后句', speaker: '乙' },
    { id: 'cut', start: 6, end: 9, text: '已剪掉' },
  ]
  p.subtitleLibrary = {
    target: 'en',
    layout: 'source-first',
    unmatched: { en: [{ start: 0, end: 1, text: 'Review' }] },
  }
  const linked = captionOps(p.transcript)
  linked[0].text = '校对\nChecked'
  linked[0].captionStyle = defaultCaptionStyle(true)
  linked[4].status = 'disabled'
  p.operations.push(...linked, {
    id: 'manual',
    kind: 'caption',
    start: 4.5,
    end: 5.5,
    text: '手工',
    status: 'applied',
  })
  const snapshot = structuredClone(p)
  const initial = openHistory(p, '打开')
  const incoming = [
    { id: 'a1', start: 4.5, end: 4.75, text: '新' },
    { id: 'a2', start: 4.75, end: 5.25, text: '保留！' },
    { id: 'a3', start: 5.25, end: 5.5, text: '后' },
  ]
  const { before, after, crossing, edit } = reviewSelection(p, incoming, scope)
  assert.deepEqual(p, snapshot)
  assert.equal(initial.history.length, 1)
  assert.equal(crossing, 2)
  assert.deepEqual(
    before.map(({ cue, crossing }) => [cue.id, crossing]),
    [
      ['left', true],
      ['same', false],
      ['right', true],
    ],
  )
  assert.deepEqual(
    after.map(({ start, end }) => [start, end]),
    [
      [3.25, 3.375],
      [3.375, 3.625],
      [3.625, 3.75],
    ],
  )
  assert.equal(after[1].cue.translations?.en, 'Keep')
  assert.deepEqual(
    edit.subtitleLibrary?.unmatched.en?.map((line) => line.text),
    ['Review', 'Before'],
  )
  assert.deepEqual(
    edit.transcript.filter((c) => !incoming.some((n) => n.id === c.id)),
    [snapshot.transcript![0], ...snapshot.transcript!.slice(4)],
  )
  for (const op of p.operations) {
    const removed = op.cueId && ['left', 'same', 'right'].includes(op.cueId)
    assert.equal(edit.operations.includes(op), !removed)
  }
  const applied = appendEdit(initial, edit, '选区重新识别')
  assert.equal(applied.history.length, 2)
  assert.ok(checkProject(applied.history[1].project).captions.some((c) => c.text === '保留！\nKeep'))
  assert.deepEqual(restoreEdit(applied, 0)!.history[0].project, snapshot)
  assert.throws(() => reviewSelection(p, [], scope), /没有找到/)
  assert.throws(() => reviewSelection(p, [{ ...incoming[0], start: 4 }], scope), /超出选区/)
  assert.throws(() => reviewSelection(p, [{ ...incoming[0], id: 'previous' }], scope), /重复/)
  assert.deepEqual(p, snapshot)
})

test('invalid ranges, a muted selection, declined consent and changed ASR service cannot cause any uploads', async (t) => {
  const { p, sends } = await fixture(t)
  for (const options of [
    { scope: 'full', start: 0, end: 1 },
    { scope: 'selection' },
    { scope: 'selection', start: 2, end: 1 },
    { scope: 'selection', start: -1, end: 2 },
    { scope: 'unknown' },
    { scope: 'selection', start: 0, end: 6.1 },
    { start: 0, end: 1 },
  ])
    await assert.rejects(assist(p, 'transcribe', options, signal(), true, quiet), /scope|转录选区/)
  await assert.rejects(
    assist(p, 'transcribe', { scope: 'selection', start: 2, end: 3 }, signal(), true, quiet),
    /主轨原声/,
  )
  await assert.rejects(transcribeTimeline(p, 'en', signal(), quiet), /未授权/)
  await assert.rejects(
    transcribeTimeline(p, 'en', signal(), quiet, undefined, undefined, async () => false),
    /已取消转录/,
  )
  await assert.rejects(
    transcribeTimeline(p, 'en', signal(), quiet, undefined, undefined, async (detail) => {
      assert.match(detail, /asr.invalid/)
      process.env.CUTFLOW_ASR_URL = 'https://other.invalid/v1'
      return true
    }),
    /识别服务已更改/,
  )
  assert.equal(sends.mock.callCount(), 0)
})
