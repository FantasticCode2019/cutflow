import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank } from '../src/core/document'
import { labelFromRttm } from '../src/core/speakerTurns'
import type { Cue, Project } from '../src/core/types'
import { probe, run } from '../src/desktop/media'
import { identifySpeakers } from '../src/desktop/speakers'

function line(start: number, end: number, speaker?: string): Cue {
  return { id: crypto.randomUUID(), text: '原片台词', start, end, ...(speaker && { speaker }) }
}

const labels = (rows: Cue[]) => rows.map((c) => c.speaker)
const signal = () => AbortSignal.timeout(30000)
const turn = (start: number, duration: number, speaker: string) =>
  `SPEAKER rec 1 ${start} ${duration} <NA> <NA> ${speaker} <NA> <NA>`

test('RTTM attaches unambiguous original-sequence turns and preserves text, order and prior edits', () => {
  const rows = [
    line(1, 2),
    line(0, 1),
    line(1.9, 2.1),
    line(2, 3),
    line(0, 1, '已有'),
    line(3, 4),
    line(4, 5),
    line(5, 6),
    line(6, 7),
  ]
  const copy = structuredClone(rows)
  const doc = [
    '\uFEFF;; sample',
    'SPKR-INFO rec 1 <NA> <NA> <NA> unknown narrator <NA> <NA>',
    turn(2, 1, 'A'),
    turn(0, 1, 'B'),
    turn(1, 0.3, 'C'),
    turn(1.7, 0.3, 'C'),
    turn(2.7, 0.1, 'C'),
    turn(3, 0.4, 'A'),
    turn(3.1, 0.4, 'A'),
    turn(4, 0.4, 'A'),
    turn(4.2, 0.7, 'A'),
    turn(6, 1, '主持人'),
  ].join('\r\n')
  const result = labelFromRttm(rows, doc)
  assert.deepEqual(labels(result), [
    'C',
    'B',
    undefined,
    undefined,
    '已有',
    undefined,
    'A',
    undefined,
    '主持人',
  ])
  assert.deepEqual(rows, copy)
  assert.deepEqual(
    result.map(({ speaker, ...r }) => r),
    copy.map(({ speaker, ...r }) => r),
  )
})
test('RTTM refuses ambiguous timelines, malformed times and unsafe labels', () => {
  const rows = [line(0, 1)]
  for (const doc of [
    '',
    'invalid',
    turn(-1, 1, 'A'),
    turn(0, 0, 'A'),
    turn(0, NaN, 'A'),
    turn(0, 1, '<NA>'),
    turn(0, 1, '\u202eA'),
    turn(0, 1, 'A'.repeat(41)),
    turn(0, 1, 'A') + '\n' + turn(1, 1, 'B').replace('rec', 'another'),
  ]) {
    assert.throws(() => labelFromRttm(rows, doc))
  }
})

// A deterministic acoustic fixture to check grouping and time mapping,
// not a real-world speech accuracy measurement.
async function recording(t: TestContext, name: string, channels = 1) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-mixed-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, name + '.mkv')
  const rate = 16000
  const hz = [100, 148, 230, 103, 145, 225, 0, 100, 234, 0]
  const samples = Buffer.alloc(rate * hz.length * 2)
  for (let i = 0; i < hz.length * rate; i++) {
    const second = Math.floor(i / rate)
    const phase = (2 * Math.PI * hz[second] * (i % rate)) / rate
    const wave = Math.sin(phase) + 0.32 * Math.sin(2 * phase) + 0.21 * Math.sin(3 * phase)
    samples.writeInt16LE(wave * (second < 3 ? 10000 : 3500), i * 2)
  }
  await run(
    'ffmpeg',
    [
      '-f',
      'lavfi',
      '-i',
      'color=s=32x32:r=5:d=' + hz.length,
      '-f',
      's16le',
      '-ar',
      String(rate),
      '-ac',
      '1',
      '-i',
      'pipe:0',
      '-ac',
      String(channels),
      '-c:a',
      'pcm_s16le',
      '-c:v',
      'mpeg4',
      path,
    ],
    { stdin: samples },
  )
  return probe(path)
}

test('mono and duplicated stereo use independent candidate groups, keep manual names and allow cancellation', async (t) => {
  const a = await recording(t, 'mono')
  const b = await recording(t, 'dual', 2)
  const transcript = [
    ...Array.from({ length: 7 }, (_, i) => line(i, i + 1)),
    line(7, 9),
    line(9, 9.2),
    line(9, 10, '说话人 1'),
    ...Array.from({ length: 6 }, (_, i) => line(10 + i, 11 + i)),
  ]
  const p: Project = { ...blank(), assets: [a, b], sequence: [a.id, b.id], transcript }
  const original = structuredClone(p)
  t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upload'))
  const result = await identifySpeakers(p, signal(), 'mixed')
  assert.deepEqual(
    labels(result),
    [2, 3, 4, 2, 3, 4, 0, 0, 0, 1, 5, 6, 7, 5, 6, 7].map((n) => (n ? '说话人 ' + n : undefined)),
  )
  assert.deepEqual(p, original)
  const abort = new AbortController()
  const pending = identifySpeakers(p, abort.signal, 'mixed')
  abort.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(identifySpeakers(p, signal(), 'other' as 'mixed'), /未知/)
})
test('short, single-group and repeated copies of the same source intervals cannot create confident groups', async (t) => {
  const a = await recording(t, 'repeat')
  const p: Project = {
    ...blank(),
    assets: [a],
    sequence: [a.id, a.id],
    ranges: [
      { in: 0, out: 2 },
      { in: 0, out: 2 },
    ],
    transcript: [line(0, 1), line(1, 2), line(2, 3), line(3, 4), line(1.6, 2.4)],
  }
  assert.ok((await identifySpeakers(p, signal(), 'mixed')).every((c) => !c.speaker))
  const one = {
    ...blank(),
    assets: [a],
    sequence: [a.id],
    transcript: [line(0, 1), line(3, 4), line(7, 8), line(2, 2.2), line(5, 5.2)],
  }
  assert.ok((await identifySpeakers(one, signal(), 'mixed')).every((c) => !c.speaker))
})

test('cross-source grouping reuses acoustic labels across recordings without overwriting saved names or overlapping dialogue', async (t) => {
  const a = await recording(t, 'first')
  const b = await recording(t, 'second', 2)
  const transcript = [
    line(0, 1, '嘉宾'),
    line(1, 2),
    line(10, 11),
    line(11, 12),
    line(12, 13),
    line(12.5, 13),
  ]
  const p: Project = { ...blank(), assets: [a, b], sequence: [a.id, b.id], transcript }
  const guesses = await identifySpeakers(p, signal(), 'cross')
  assert.ok(guesses[0].speaker && guesses[1].speaker)
  assert.notEqual(guesses[0].speaker, guesses[1].speaker)
  assert.equal(guesses[0].speaker, guesses[2].speaker)
  assert.equal(guesses[1].speaker, guesses[3].speaker)
  assert.equal(guesses[4].speaker, undefined)
  assert.equal(guesses[5].speaker, undefined)
  assert.equal(transcript[0].speaker, '嘉宾')
})
