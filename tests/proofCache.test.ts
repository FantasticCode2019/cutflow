import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { utimesSync } from 'node:fs'
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { blank } from '../src/core/document'
import type { ProofStats } from '../src/core/proof'
import { binary, probe } from '../src/desktop/media'
import { proof } from '../src/desktop/delivery'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
const pixel = (file: string, at: string) =>
  ff(
    '-ss',
    at,
    '-i',
    file,
    '-frames:v',
    '1',
    '-vf',
    'crop=2:2:100:100',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  )

test('segment reuse is local in both directions, including a single selected segment and damaged cache', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-proof-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const file = join(dir, 'source.mp4'),
    cache = join(dir, 'proofs')
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=red:s=160x90:r=30:d=12,drawbox=color=blue:t=fill:enable=gte(t\\,10)',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=540:duration=12:sample_rate=48000',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    file,
  )
  const a = await probe(file)
  const p = { ...blank(), assets: [a], sequence: [a.id] }
  const signal = AbortSignal.timeout(60_000)
  const get = async (range?: [number, number]) => {
    let stats!: ProofStats
    const progress: number[] = []
    const path = await proof(
      p,
      cache,
      {},
      (v) => progress.push(v),
      signal,
      'current',
      720,
      range,
      (s) => (stats = s),
    )
    assert.equal(progress.at(-1), 1)
    assert.deepEqual(
      progress,
      [...progress].sort((a, b) => a - b),
    )
    return { path, ...stats }
  }
  const first = await get()
  assert.equal(first.parts, 2)
  assert.equal(first.reused, 0)
  assert.ok(pixel(first.path, '9.9')[0] > 220 && pixel(first.path, '10')[2] > 220)
  p.name = '改名也能复用'
  p.revision++
  assert.ok((await get()).hit)
  const tail = await get([10, 12])
  assert.equal(tail.reused, 1)
  assert.equal((await probe(tail.path)).duration, 2)
  assert.ok(pixel(tail.path, '0')[2] > 220)
  const across = await get([9.9, 10.1])
  assert.equal((await probe(across.path)).duration, 0.2)
  assert.ok(pixel(across.path, '0')[0] > 220 && pixel(across.path, '0.12')[2] > 220)
  p.operations.push({ id: 'left', kind: 'volume', status: 'applied', value: 0, start: 1, end: 2 })
  const changed = await get()
  assert.notEqual(changed.path, first.path)
  assert.equal(changed.reused, 1)
  p.operations.push({ id: 'right', kind: 'volume', status: 'applied', value: 0, start: 10, end: 11 })
  const last = await get()
  assert.equal(last.reused, 1)
  await writeFile(last.path, 'damaged')
  const restored = await get()
  assert.equal(restored.reused, 2)
  assert.equal((await probe(restored.path)).duration, 12)
  assert.ok((await readdir(cache)).every((f) => /^[a-f0-9]{64}\.mp4$/.test(f)))
  const ctrl = new AbortController()
  await assert.rejects(
    proof(
      p,
      cache,
      {},
      (v) => {
        if (v > 0) ctrl.abort()
      },
      ctrl.signal,
      'current',
      720,
      [4, 10.5],
    ),
    /abort/i,
  )
  assert.equal((await get()).hit, true)
})

test('half-frame tails render and changed inputs cannot publish under an earlier cache key', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-revision-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'video.mp4')
  ff('-f', 'lavfi', '-i', 'color=blue:s=160x90:r=30:d=11', '-c:v', 'libx264', file)
  const a = await probe(file)
  const p = { ...blank(), assets: [a], sequence: [a.id], ranges: [{ in: 0, out: 10.35 }] }
  const signal = AbortSignal.timeout(30_000)
  const cache = join(dir, 'cache')
  const path = await proof(p, cache, {}, () => {}, signal)
  assert.equal(Math.round((await probe(path)).duration * 30), 311)
  let changed = false
  const other = join(dir, 'other')
  await assert.rejects(
    proof(
      p,
      other,
      {},
      (v) => {
        if (!changed && v === 0) {
          changed = true
          const future = new Date(Date.now() + 10000)
          utimesSync(file, future, future)
        }
      },
      signal,
    ),
    /合成期间素材发生变化/,
  )
  assert.ok(changed)
  assert.equal((await readdir(other)).length, 0)
})
