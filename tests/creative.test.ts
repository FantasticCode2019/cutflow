import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFile, mkdtemp, readdir, readFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank, checkProject, serialize } from '../src/core/document'
import { compile } from '../src/core/timeline'
import { graphicLayers } from '../src/core/graphics'
import {
  animate,
  layers,
  indexes,
  descriptions,
  montage,
  buildMontage,
  totalSeconds,
  cutCandidates,
  beatMoves,
  quantize,
} from '../src/core/creative'
import { binary, probe } from '../src/desktop/media'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { sceneIndex, storyboard, musicBeats, onsets } from '../src/desktop/creativeMedia'
import { clearAnalysisCache } from '../src/desktop/transcriptCache'

function fixture() {
  const p = blank()
  p.assets.push({
    id: 'a',
    kind: 'video',
    path: 'a.mp4',
    name: 'a',
    url: '',
    duration: 6,
    width: 320,
    height: 180,
    fps: 30,
    hasAudio: false,
  })
  p.sequence = ['a']
  return p
}

test('scene descriptions match frame IDs exactly and never trust provider-supplied times or paths', () => {
  const frames = [
    { time: 2, start: 2, end: 4, pixels: new Uint8Array() },
    { time: 4, start: 4, end: 6, pixels: new Uint8Array() },
  ]
  const one = { id: 9, text: '设置', start: 55, path: 'ignored' },
    two = { id: 10, text: '导出' }
  assert.deepEqual(descriptions({ descriptions: [two, one] }, frames, 9), [
    { start: 2, end: 4, text: '设置' },
    { start: 4, end: 6, text: '导出' },
  ])
  for (const result of [
    null,
    [],
    [one],
    [one, one],
    [one, { id: 10, text: ' ' }],
    [one, { id: 11, text: 'unknown' }],
  ])
    assert.throws(() => descriptions({ descriptions: result }, frames, 9))
  assert.deepEqual(indexes({ ids: [2, 1] }, 2), [1, 0])
  for (const ids of [[0], [1, 1], [1.1], ['2'], [3]]) assert.throws(() => indexes({ ids }, 2))
})

test('silent highlight edits protect pinned ranges and preserve unselected windows', () => {
  const p = fixture()
  const [v] = p.assets
  const w = { start: 1, end: 5 }
  const choices = [
    { start: 2, end: 2.8, text: 'setup' },
    { start: 2.7, end: 3, text: 'pin' },
    { start: 4, end: 4.5, text: 'export' },
  ]
  assert.equal(totalSeconds(montage(choices, v.duration)), 1.5)
  const next = { ...p, ...buildMontage(p, v, choices, 'trim', w) }
  assert.deepEqual(
    checkProject(next).clips.map((c) => [c.in, c.out]),
    [
      [0, 1],
      [2, 3],
      [4, 4.5],
      [5, 6],
    ],
  )
  const added = { ...p, ...buildMontage(p, v, choices, 'append', w) }
  assert.equal(checkProject(added).duration, 7.5)
  assert.throws(() => buildMontage(added, v, choices, 'trim', w), /一处引用/)
  p.operations.push({ id: 'earlier', kind: 'cut', start: 2.1, end: 2.2, status: 'applied' })
  assert.throws(() => buildMontage(p, v, choices, 'trim', w), /遮住/)
  assert.equal(p.operations.length, 1)
})

test('story layers are editable native effects on the presentation clock after speed and cut edits', () => {
  const p = fixture()
  p.operations.push(
    { id: 'speed', kind: 'speed', start: 0, end: 2, value: 2, status: 'applied' },
    { id: 'cut', kind: 'cut', start: 2, end: 3, status: 'applied' },
  )
  const layer = { start: 1, end: 3, text: '导出', style: 'chapter' }
  const animated = { ...p, ...animate(p, [layer]) }
  const t = checkProject(animated)
  assert.equal(t.duration, 4)
  assert.equal(animated.operations.at(-1)!.start, 3)
  assert.equal(animated.operations.at(-1)!.end, 5)
  assert.equal(graphicLayers(t, 1.5)[0].text, '导出')
  assert.equal(graphicLayers(t, 3.01).length, 0)
  assert.ok(serialize(animated).includes('chapter'))
  for (const bad of [{ start: -1 }, { end: 100 }, { start: 4 }, { style: 'constructor' }, { text: ' ' }]) {
    assert.throws(() => layers({ layers: [{ ...layer, ...bad }] }, 4))
  }
})

test('music alignment retimes adjacent cuts together without moving music or losing a frame of source', () => {
  const p = fixture()
  p.assets.push({ ...p.assets[0], id: 'track', kind: 'audio', hasAudio: true })
  p.operations.push(
    { kind: 'music', id: 'song', assetId: 'track', status: 'applied', start: 0, end: 6 },
    ...[2, 4].map((start) => ({
      kind: 'split' as const,
      id: 's' + start,
      start,
      end: start,
      status: 'applied' as const,
    })),
  )
  const cuts = cutCandidates(compile(p), [1.88, 2.1, 4.25], 0.3)
  assert.deepEqual(cuts, [
    { id: 1, at: 2, nearby: [1.88, 2.1] },
    { id: 2, at: 4, nearby: [4.25] },
  ])
  assert.throws(() => beatMoves({ matches: [{ id: 1, beat: 4.25 }] }, cuts))
  const moves = beatMoves(
    {
      matches: [
        { id: 1, beat: 1.88 },
        { id: 2, beat: 4.25 },
      ],
    },
    cuts,
  )
  const result = checkProject({ ...p, ...quantize(p, 'song', moves) })
  assert.deepEqual(result.music, compile(p).music)
  assert.equal(result.duration, 6)
  assert.deepEqual(
    result.clips.map((c) => Math.round(c.start * 100)),
    [0, 188, 425],
  )
  assert.deepEqual(
    result.clips.map((c) => [c.in, c.out]),
    [
      [0, 2],
      [2, 4],
      [4, 6],
    ],
  )
  assert.equal(p.operations.length, 3)
})

test('sampled frames, cache invalidation, cancellation and local PCM onsets work with real FFmpeg', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 创作-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const video = join(dir, 'private.mp4'),
    audio = join(dir, 'music.wav')
  const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-hide_banner', '-v', 'error', ...args])
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=black:s=320x180:d=2:r=10',
    '-f',
    'lavfi',
    '-i',
    'color=white:s=320x180:d=2:r=10',
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0',
    '-c:v',
    'libx264',
    video,
  )
  const asset = await probe(video)
  asset.fingerprint = await mediaFingerprint(video)
  const signal = AbortSignal.timeout(15000)
  const { token, frames } = await storyboard(asset, 0, signal)
  assert.deepEqual(
    frames.map((f) => [f.start, f.end]),
    [
      [0, 2],
      [2, 4],
    ],
  )
  assert.ok(frames[1].pixels[0] > 245)
  const shots = frames.map(({ start, end }, i) => ({ start, end, text: '镜头' + i }))
  const cache = join(dir, 'cache')
  await sceneIndex(cache, asset, 0, signal, { token, shots })
  assert.deepEqual((await sceneIndex(cache, { ...asset, id: 'reopened' }, 0, signal)).shots, shots)
  const file = join(cache, (await readdir(cache))[0])
  assert.doesNotMatch(await readFile(file, 'utf8'), /private|pixels|base64/)
  await utimes(video, new Date(0), new Date(0))
  assert.deepEqual((await sceneIndex(cache, asset, 0, signal)).shots, [])
  await assert.rejects(sceneIndex(cache, asset, 0, signal, { token, shots }), /变化/)
  await clearAnalysisCache(cache)
  assert.deepEqual(await readdir(cache), [])
  await appendFile(video, 'x')
  await assert.rejects(sceneIndex(cache, asset, 0, signal), /变化/)
  await assert.rejects(storyboard(asset, 0, AbortSignal.abort()), /abort/i)
  ff(
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=if(lt(mod(t+0.25\\,0.5)\\,0.05)\\,0.8*sin(2*PI*80*t)\\,0):s=8000:d=2',
    audio,
  )
  const track = await probe(audio)
  track.fingerprint = await mediaFingerprint(audio)
  const beats = await musicBeats(track, 0.5, 3, signal)
  assert.deepEqual(beats, [0.25, 0.75, 1.25, 1.75, 2.25, 2.75])
  assert.deepEqual(onsets(Buffer.alloc(16000)), [])
})
