import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { binary, probe, render } from '../src/desktop/media'
import { blank } from '../src/core/document'
import { compile } from '../src/core/timeline'
import test from 'node:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Operation, Timeline } from '../src/core/types'
import { graphicCues, graphicKey, graphicLayers, graphicStyles, subtitleStyles } from '../src/core/graphics'
import { graphicTrack } from '../src/desktop/graphics'
import { graphicFrames, drawGraphics } from '../src/ui/graphics'

function op(style: string, start = 0, end = 3): Operation {
  return {
    kind: 'effect',
    status: 'applied',
    start,
    end,
    effect: Object.hasOwn(subtitleStyles, style) ? 'subtitle' : 'graphic',
    id: style,
    params: { style },
    text: 'Hi 👩‍🚀\n你好',
  }
}
function timeline(...effects: Operation[]): Timeline {
  return { effects, clips: [], music: [], captions: [], sourceDuration: 3600, duration: 3600 }
}

test('real FFmpeg overlays the sparse graphics lane above captions without leaking into gaps', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-layer-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
  const source = join(dir, 'main.mp4'),
    dest = join(dir, 'result.mp4')
  ff('-f', 'lavfi', '-i', 'color=black:s=240x160:r=30:d=1', '-c:v', 'libx264', source)
  const picture = (color: string) =>
    'data:image/png;base64,' +
    ff(
      '-f',
      'lavfi',
      '-i',
      'color=' + color + ':s=240x160,format=rgba',
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      '-',
    ).toString('base64')
  const asset = await probe(source)
  const project = {
    ...blank(),
    assets: [asset],
    sequence: [asset.id],
    operations: [op('slide', 0.21, 0.5), op('title', 0.71, 0.9)],
  }
  const timeline = compile(project)
  timeline.captions = [{ id: 'base', text: '常规字幕', start: 0, end: 0.8 }]
  const white = picture('white')
  const frames: Record<string, string> = { base: picture('0x606060') }
  for (const cue of graphicCues(timeline)) frames[cue.id] = white
  await render(
    project,
    timeline,
    dest,
    { width: 240, height: 160 },
    frames,
    () => {},
    AbortSignal.timeout(30000),
  )
  const samples = ff('-i', dest, '-vf', 'scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
  assert.equal(samples.length, 30)
  for (let n = 0; n < 30; n++) {
    const expected = (n >= 7 && n < 15) || (n >= 22 && n < 27) ? 255 : n < 24 ? 96 : 0
    assert(Math.abs(samples[n] - expected) < 5, 'frame ' + n + ' expected ' + expected + ' got ' + samples[n])
  }
})
test('graphics have one bounded, non-overlapping frame schedule on the output clock', () => {
  const t = timeline(
    op('progress', 0.01, 3600),
    op('bug', 1, 3),
    op('slide', 2, 3),
    { ...op('title'), status: 'disabled' },
    op('constructor'),
  )
  const frames = graphicCues(t)
  assert(frames.length < 140)
  assert.equal(graphicKey(t, 0.01), '')
  assert.equal(graphicKey(t, 1 / 30), '@cutflow:graphics/1')
  assert.deepEqual(
    graphicLayers(t, 2).map((v) => v.style),
    ['progress', 'bug', 'slide'],
  )
  assert.equal(graphicLayers(t, 3).length, 1)
  assert.equal(graphicLayers(t, 3599.99)[0].progress, 1)
  assert.equal(graphicKey(t, 3600), '')
  for (const [i, cue] of frames.entries()) {
    if (i) assert.equal(frames[i - 1].end, cue.start)
    assert.equal(graphicKey(t, cue.start), cue.id)
    assert.equal(graphicKey(t, (cue.start + cue.end) / 2), cue.id)
  }
})
test('countdown reaches zero, one-frame animations stay visible, gaps are blank', () => {
  const t = timeline(
    { ...op('countdown', 0, 4), params: { style: 'countdown', from: 3 } },
    op('pop', 5, 5.02),
    op('title', 6.01, 6.02),
  )
  assert.deepEqual(
    graphicCues(t).map((c) => c.start),
    [0, 1, 2, 3, 5],
  )
  assert.deepEqual(
    [0, 1, 2, 3].map((time) => graphicLayers(t, time)[0].count),
    [3, 2, 1, 0],
  )
  assert.equal(graphicKey(t, 4), '')
  assert.equal(graphicLayers(t, 5)[0].enter, 1)
  assert.equal(graphicLayers(t, 5)[0].exit, 1)
})
function mockCanvas(width: number, height: number) {
  const calls: string[] = []
  const context = new Proxy(
    { measureText: (text: string) => ({ width: text.length * 30 }) },
    {
      get(target, key) {
        return (
          Reflect.get(target, key) ??
          ((...args: unknown[]) => {
            assert(!args.some((arg) => typeof arg === 'number' && !Number.isFinite(arg)))
            calls.push(String(key))
          })
        )
      },
    },
  )
  return { calls, canvas: { width, height, getContext: () => context } as unknown as HTMLCanvasElement }
}
test('all templates and subtitles paint in both orientations and restore their context', () => {
  const styles = [...Object.keys(graphicStyles), ...Object.keys(subtitleStyles)]
  assert.equal(styles.length, 13)
  for (const style of styles)
    for (const [w, h] of [
      [720, 1280],
      [1280, 720],
      [720, 720],
    ]) {
      const { canvas, calls } = mockCanvas(w, h)
      drawGraphics(canvas, timeline(op(style)), 1)
      assert(calls.includes(style === 'progress' ? 'fillRect' : 'fillText'), style)
      assert.equal(calls.filter((v) => v === 'save').length, calls.filter((v) => v === 'restore').length)
      if (style === 'karaoke') assert(calls.includes('clip'))
    }
})
test('UI PNGs and desktop track agree on IDs and clock, including cancellation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-graphics-'))
  const t = timeline(op('fade'), op('chapter', 2, 5))
  const ctrl = new AbortController()
  const { canvas } = mockCanvas(0, 0)
  Object.defineProperty(globalThis, 'document', {
    value: { createElement: () => canvas },
    configurable: true,
  })
  try {
    const size = { width: 720, height: 1280 }
    const pngs = await graphicFrames(t, size, async () => 'data:image/png;base64,abc', ctrl.signal)
    assert.equal(canvas.width, 0)
    const run = () =>
      graphicTrack(t, pngs, dir, 720, 1280, ctrl.signal, async (cues, images, staging) => {
        assert.deepEqual(
          cues.map((c) => c.id),
          Object.keys(images),
        )
        assert.equal(staging, join(dir, 'graphics'))
        assert((await stat(staging)).isDirectory())
        return join(staging, 'captions.ffconcat')
      })
    assert.equal(await run(), join(dir, 'graphics', 'captions.ffconcat'))
    delete pngs[Object.keys(pngs)[0]]
    await assert.rejects(run(), /缺少动态图形/)
    await assert.rejects(
      graphicFrames(
        t,
        size,
        async () => {
          ctrl.abort()
          return ''
        },
        ctrl.signal,
      ),
      /abort/i,
    )
    assert.equal(canvas.height, 0)
    await assert.rejects(run(), /abort/i)
  } finally {
    Reflect.deleteProperty(globalThis, 'document')
    await rm(dir, { recursive: true, force: true })
  }
})
