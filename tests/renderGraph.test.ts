import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import type { Asset, SourceRange } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'
import { appendMusic, prepareClipAudio } from '../src/desktop/media/audioGraph'
import { appendMainTrack } from '../src/desktop/media/mainTrack'
import { resolveOutput, type RenderOptions } from '../src/desktop/media/output'
import { applyWindow, createRenderGraph } from '../src/desktop/media/renderGraph'
import { appendManifest, appendOverlays } from '../src/desktop/media/videoGraph'

const size = { width: 160, height: 90 }
const video: Asset = {
  ...size,
  id: 'v',
  kind: 'video',
  path: 'v.mov',
  name: 'v.mov',
  url: '',
  duration: 60,
  fps: 30,
  hasAudio: true,
}
const audio: Asset = { ...video, id: 'a', kind: 'audio', path: 'a.wav', name: 'a.wav' }

function plan(options: RenderOptions = {}, ranges: SourceRange[] = [{ in: 0, out: 1 }]) {
  const assets = [video, audio]
  const timeline = checkProject({ ...blank(), assets, sequence: ranges.map(() => video.id), ranges })
  return createRenderGraph(assets, timeline, resolveOutput(timeline, size, options))
}

test('main track reuses forward seeks, reopens backward cuts and retains audio-only fragments', async () => {
  const p = plan({}, [
    { in: 31, out: 31.01 },
    { in: 32, out: 32.06 },
    { in: 0, out: 0.04 },
  ])
  const seeks: number[] = []
  await appendMainTrack(p, async (_, from) => {
    seeks.push(from)
    return from === 31 ? 29 : 0
  })
  assert.deepEqual(seeks, [31, 0])
  assert.equal(p.inputs.filter((arg) => arg === resolve(video.path)).length, 2)
  assert.deepEqual(p.inputs.slice(0, 5), ['-ss', '29', '-noaccurate_seek', '-itsoffset', '29'])
  assert.match(p.graph[0], /^\[0:a:0\].*atrim=end_sample=480,.*\[a0\]$/)
  assert.match(p.graph[1], /^\[0:V:0\].*end_frame=2,.*\[v1\]$/)
  assert.match(p.graph[3], /^\[1:V:0\].*end_frame=1,.*\[v2\]$/)
  assert.match(p.graph.at(-2)!, /^\[v1\]\[v2\]concat=n=2:v=1:a=0/)
  assert.match(p.graph.at(-1)!, /^\[a0\]\[a1\]\[a2\]concat=n=3:v=0:a=1/)
})

test('clip mixer trims detached audio before tempo, delays in samples and keeps looping music separate', () => {
  const p = plan()
  const track = { assetId: audio.id, volume: 0.75, end: 1 }
  p.timeline.music = [
    { ...track, id: 'late', start: 0.5, mediaOffset: 3 },
    { ...track, id: 'take', start: 0.25, mediaOffset: 2, speed: 4, detached: true },
    { ...track, id: 'early', start: 0.1, mediaOffset: 1 },
  ]
  const mixer = prepareClipAudio(p)
  assert.equal(p.addInput(video.path), 1)
  assert.equal(mixer(0, 1, true), '[a0]')
  assert.match(
    p.graph[1],
    /^\[0:a:0\]atrim=start=2\.0000000:end=5\.0000000,.*atempo=2,atempo=2,.*atrim=end_sample=36000,adelay=12000S/,
  )
  assert.match(p.graph[2], /amix=inputs=2:normalize=0\[a0\]$/)
  assert.deepEqual(appendMusic(p), ['[m2]', '[m3]'])
  assert.match(p.graph[3], /atrim=start=1\.0000000:.*adelay=4800S/)
  assert.match(p.graph[4], /atrim=start=3\.0000000:.*adelay=24000S/)
  assert.equal(p.inputs.filter((v) => v === '-stream_loop').length, 2)
  assert.deepEqual(
    p.timeline.music.map((t) => t.id),
    ['late', 'take', 'early'],
  )
})

test('overlay and fade bounds use the first presentation tick and invisible layers allocate no input', () => {
  const p = plan({ encoding: { fps: 29.97, codec: 'h264', quality: 'high' } })
  const item = { assetId: video.id, start: 0.15, end: 0.4 }
  p.timeline.overlays = [
    { ...item, id: 'hidden', layer: { track: 1, x: 50, y: 50, scale: 20, rotation: 0, opacity: 0 } },
    { ...item, id: 'active' },
  ]
  p.timeline.fades = [{ id: 'fade', start: 0.5, end: 0.9 }]
  assert.equal(appendOverlays(p), '[fade0]')
  assert.match(p.graph[0], /^\[picture\]settb=1001\/30000,/)
  assert.match(p.graph[1], /^\[0:V:0\].*end_frame=7,.*setpts=N\+5/)
  assert.match(p.graph[2], /enable='between\(n,5,11\)'\[layer0\]$/)
  assert.match(p.graph[3], /^\[layer0\].*between\(n,15,20\).*between\(n,21,26\)/)
  assert.deepEqual(applyWindow(p, '[fade0]', '[sound]'), { picture: '[fade0]', sound: '[sound]' })
  assert.equal(p.graph.length, 4)
})

test('window trims the final picture after captions and graphics and cuts exactly the mixed audio samples', () => {
  const p = plan({ preview: { scale: 1, window: { fromFrame: 7, toFrame: 22 } } })
  const captions = appendManifest(p, '[fx0]', 'a.ffconcat', 'caption')
  const final = appendManifest(p, captions, 'b.ffconcat', 'graphic')
  assert.deepEqual(applyWindow(p, final, '[mixout]'), { picture: '[windowVideo]', sound: '[windowAudio]' })
  assert.equal(p.inputs.filter((v) => v === 'concat').length, 2)
  assert.equal(p.graph[1], '[captionClock][0:v:0]overlay[subtitled]')
  assert.equal(p.graph[2], '[subtitled]settb=1/30,setpts=N[graphicClock]')
  assert.match(p.graph[4], /^\[drawn\]trim=start_frame=7:end_frame=22,/)
  assert.match(p.graph[5], /^\[mixout\].*atrim=start_sample=11200:end_sample=35200,/)
})

test('invalid tracks and a cancelled seek stop graph construction before encoding', async () => {
  const p = plan()
  const stopped = new Error('cancelled')
  await assert.rejects(
    appendMainTrack(p, async () => {
      throw stopped
    }),
    stopped,
  )
  assert.deepEqual(p.inputs, [])
  p.timeline.overlays = [{ id: 'bad', assetId: audio.id, start: 0, end: 1 }]
  assert.throws(() => appendOverlays(p), /补充画面/)
  p.timeline.music = [{ id: 'bad', assetId: audio.id, start: 0, end: 1, volume: NaN }]
  assert.throws(() => appendMusic(p), /时间线参数/)
  assert.deepEqual(p.graph, [])
})

test('proof slice preserves a retimed crossfade, keyed layer, caption and music on one frame clock', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-graph-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ff = (...args: string[]) =>
    execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args], { maxBuffer: 4 * 1024 * 1024 })
  const movie = join(dir, 'main.mov'),
    dot = join(dir, 'layer.png'),
    music = join(dir, 'music.wav')
  ff(
    '-f',
    'lavfi',
    '-i',
    "color=red:s=160x90:r=30:d=3,drawbox=color=blue:t=fill:enable='gte(t,2)'",
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:r=48000:d=3',
    '-c:v',
    'libx264',
    '-c:a',
    'pcm_s16le',
    movie,
  )
  ff('-f', 'lavfi', '-i', 'color=lime:s=32x18', '-frames:v', '1', dot)
  ff('-f', 'lavfi', '-i', 'sine=f=880:r=48000:d=1', music)
  const marker = ff(
    '-f',
    'lavfi',
    '-i',
    'color=black@0:s=160x90,format=rgba,drawbox=w=24:h=20:color=white:t=fill:replace=1',
    '-frames:v',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2pipe',
    '-',
  )
  const p = blank()
  p.assets = await Promise.all([movie, dot, music].map((path) => probe(path)))
  const [scene, overlay, bed] = p.assets
  p.sequence = [scene.id]
  p.operations = [
    { id: 'split', kind: 'split', status: 'applied', start: 2, end: 2 },
    { id: 'fast', kind: 'speed', status: 'applied', start: 0, end: 2, value: 2 },
    {
      id: 'fade',
      kind: 'effect',
      effect: 'transition',
      status: 'applied',
      start: 0,
      end: 3,
      params: { style: 'fade', duration: 0.4 },
    },
    {
      id: 'move',
      kind: 'overlay',
      status: 'applied',
      start: 0,
      end: 3,
      assetId: overlay.id,
      layer: {
        track: 1,
        x: 20,
        y: 50,
        scale: 20,
        rotation: 0,
        opacity: 100,
        keys: [
          { time: 0, x: 20, y: 50 },
          { time: 1.6, x: 80, y: 50 },
        ],
      },
    },
    { id: 'label', kind: 'caption', status: 'applied', start: 0.8, end: 2.6, text: 'label' },
    { id: 'bed', kind: 'music', status: 'applied', assetId: bed.id, start: 0, end: 3, value: 0.5 },
  ]
  const timeline = checkProject(p)
  assert.equal(timeline.duration, 1.6)
  async function encode(name: string, window?: { fromFrame: number; toFrame: number }) {
    const path = join(dir, name + '.mp4')
    await render(
      p,
      timeline,
      path,
      size,
      { label: 'data:image/png;base64,' + marker.toString('base64') },
      () => {},
      AbortSignal.timeout(30_000),
      { preview: { scale: 1, intermediate: true, window } },
    )
    const pixels = ff('-i', path, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
    const pcm = ff('-i', path, '-f', 's16le', '-')
    const first = window?.fromFrame ?? 0
    const count = (window?.toFrame ?? 48) - first
    assert.equal(pixels.length, count * 160 * 90 * 3)
    assert.equal(pcm.length, count * 1600 * 4)
    function pixel(n: number, x: number, y: number) {
      const offset = ((n - first) * 160 * 90 + y * 160 + x) * 3
      return [...pixels.subarray(offset, offset + 3)]
    }
    for (const n of [12, 24, 38]) {
      const position = Math.round(160 * (0.2 + (0.6 * n) / 48))
      assert.ok(pixel(n, position, 45)[1] > 220, 'moving layer at frame ' + n)
    }
    assert.ok(pixel(12, 8, 8).every((c) => c > 220))
    assert.ok(pixel(38, 8, 8)[0] < 25)
    assert.ok(pixel(12, 90, 72)[0] > 220)
    const [r, , b] = pixel(24, 90, 72)
    assert.ok(Math.abs(r - 128) < 25 && Math.abs(b - 128) < 25)
    assert.ok(pixel(38, 90, 72)[2] > 220)
    return pcm
  }
  const full = await encode('whole')
  const slice = await encode('slice', { fromFrame: 12, toFrame: 39 })
  assert.ok(slice.equals(full.subarray(12 * 1600 * 4, 39 * 1600 * 4)))
  // Both the second shot and the music after its loop must actually be audible.
  // Measure 100 ms from the left channel, well clear of the crossfade.
  for (const hz of [440, 880]) {
    let sin = 0,
      cos = 0
    for (let n = 0; n < 4800; n++) {
      const value = full.readInt16LE((52800 + n) * 4)
      const phase = (2 * Math.PI * hz * n) / 48000
      sin += value * Math.sin(phase)
      cos += value * Math.cos(phase)
    }
    assert.ok(Math.hypot(sin, cos) / 4800 > 200, 'missing tone at ' + hz + ' Hz')
  }
})
