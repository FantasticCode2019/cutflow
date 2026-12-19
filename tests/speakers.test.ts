import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank } from '../src/core/document'
import type { Cue, Project } from '../src/core/types'
import { probe, run } from '../src/desktop/media'
import { identifySpeakers } from '../src/desktop/speakers'

// One second each of left, right, mixed, silence, attenuated dual mono,
// then a left speaker with quiet independent room noise in the right mic.
async function recording(t: TestContext, channels = 2, delay = 0) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 采访-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '访谈.mkv')
  const rate = 16000
  const pcm = Buffer.alloc(rate * 6 * 4)
  for (let i = 0; i < rate * 6; i++) {
    const n = Math.floor(i / rate)
    const left = 12000 * Math.sin((i * 2 * Math.PI * 430) / rate)
    const right = 10000 * Math.sin((i * 2 * Math.PI * 870) / rate)
    pcm.writeInt16LE([left, 0, left, 0, left, left][n], i * 4)
    pcm.writeInt16LE([0, right, right, 0, left / 8, right / 8][n], i * 4 + 2)
  }
  await run(
    'ffmpeg',
    [
      '-f',
      'lavfi',
      '-i',
      'color=s=32x32:r=1:d=' + (6 + delay),
      '-f',
      's16le',
      '-ar',
      String(rate),
      '-ac',
      '2',
      '-i',
      'pipe:0',
      '-af',
      'asetpts=PTS+' + delay + '/TB',
      '-ac',
      String(channels),
      '-c:a',
      'pcm_s16le',
      '-c:v',
      'mpeg4',
      path,
    ],
    { stdin: pcm },
  )
  return probe(path)
}

function cue(start: number, end: number, speaker?: string): Cue {
  return { id: crypto.randomUUID(), text: '原文', start, end, ...(speaker && { speaker }) }
}
const signal = () => AbortSignal.timeout(30_000)

test('stereo detection rejects mixed, silent, brief and gain-shifted mono cues and preserves prior labels', async (t) => {
  const asset = await recording(t)
  const transcript = [
    cue(1, 2),
    cue(0, 1),
    cue(2, 3),
    cue(3, 4),
    cue(4, 5),
    cue(5, 6),
    cue(0.1, 0.9, '主持人'),
    cue(0.88, 1.5),
    cue(1.5, 1.6),
    cue(0, 2),
  ]
  const project = { ...blank(), assets: [asset], sequence: [asset.id], transcript }
  const snapshot = structuredClone(project)
  t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upload'))
  const result = await identifySpeakers(project, signal())
  assert.deepEqual(project, snapshot)
  assert.deepEqual(
    result.map((c) => c.speaker),
    [
      '右声道',
      '左声道',
      undefined,
      undefined,
      undefined,
      '左声道',
      '主持人',
      undefined,
      undefined,
      undefined,
    ],
  )
  assert.deepEqual(
    result.map(({ speaker, ...cue }) => cue),
    transcript.map(({ speaker, ...cue }) => cue),
  )
})

test('speaker analysis uses the original clock for offset audio, repeated and reordered trims across files', async (t) => {
  const asset = await recording(t, 2, 1)
  const mono = await recording(t, 1)
  const insert = { ...asset, id: 'silent', hasAudio: false }
  const project: Project = {
    ...blank(),
    assets: [asset, mono, insert],
    sequence: [mono.id, asset.id, asset.id, insert.id, asset.id, asset.id],
    ranges: [
      { in: 0, out: 1 },
      { in: 2, out: 2.5 },
      { in: 2.5, out: 3 },
      { in: 1, out: 2 },
      { in: 1, out: 2 },
      { in: 2, out: 3 },
    ],
    operations: [
      { id: 'cut', kind: 'cut', start: 0, end: 1, status: 'applied' },
      { id: 'speed', kind: 'speed', start: 1, end: 3, value: 2, status: 'applied' },
    ],
    transcript: [cue(0, 1), cue(1.1, 1.9), cue(2, 3), cue(3, 4), cue(4, 5), cue(1.2, 2.05)],
  }
  const found = await identifySpeakers(project, signal())
  assert.deepEqual(
    found.map((c) => c.speaker),
    [undefined, '右声道', undefined, '左声道', '右声道', undefined],
  )
  const full = { ...blank(), assets: [asset], sequence: [asset.id], transcript: [cue(0, 1), cue(1, 2)] }
  assert.deepEqual(
    (await identifySpeakers(full, signal())).map((c) => c.speaker),
    [undefined, '左声道'],
  )
  const abort = new AbortController()
  const pending = identifySpeakers(project, abort.signal)
  abort.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(identifySpeakers(project, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(identifySpeakers(blank(), signal()), /逐字稿/)
})
