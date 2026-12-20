import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { defaults } from '../src/core/effects'
import { defaultEncoding, frameClock } from '../src/core/encoding'
import { exportWindow } from '../src/core/exportRange'
import { graphicCues } from '../src/core/graphics'
import type { SegmentProgress } from '../src/core/segments'
import { binary, probe, render } from '../src/desktop/media'
import { seekStart } from '../src/desktop/media/seek'
import { renderDelivery } from '../src/desktop/segmentedExport'

const size = { width: 96, height: 64 }
const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args], { maxBuffer: 8 * 1024 * 1024 })

function marker(x: number, color: string) {
  return (
    'data:image/png;base64,' +
    ff(
      '-f',
      'lavfi',
      '-i',
      `color=black@0:s=96x64,format=rgba,drawbox=x=${x}:y=0:w=24:h=24:color=${color}:t=fill:replace=1`,
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      '-',
    ).toString('base64')
  )
}

test('segmented delivery preserves every shot, caption pose, graphic and looping GIF frame plus the continuous mix', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 交付分段-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = blank()
  const first = join(dir, 'red.mov'),
    next = join(dir, 'alternate.mov')
  const bed = join(dir, 'bed.wav'),
    sticker = join(dir, 'sticker.gif')
  function source(path: string, color: string, hz: number, extra = '') {
    ff(
      '-f',
      'lavfi',
      '-i',
      `color=${color}:s=96x64:r=30:d=14${extra}`,
      '-f',
      'lavfi',
      '-i',
      `sine=f=${hz}:r=44100:d=14`,
      '-c:v',
      'libx264',
      '-c:a',
      'pcm_s16le',
      path,
    )
  }
  source(first, 'red', 440)
  // One dropped or repeated output frame changes the colour at the centre.
  source(next, 'blue', 731, ",drawbox=c=lime:t=fill:enable='mod(n,2)'")
  ff('-f', 'lavfi', '-i', 'sine=f=211:r=48000:d=1.25', bed)
  ff(
    '-f',
    'lavfi',
    '-i',
    "color=yellow:s=16x16:r=10:d=0.4,drawbox=c=magenta:t=fill:enable='mod(n,2)'",
    sticker,
  )
  project.assets = await Promise.all([first, next, bed, sticker].map((path) => probe(path)))
  const [a, b, song, gif] = project.assets
  project.sequence = [a.id, b.id]
  project.ranges = [
    { in: 0, out: 10.211 },
    { in: 0, out: 14 },
  ]
  project.mixer = {
    music: {
      muted: false,
      solo: false,
      gain: 0.7,
      keys: [
        { time: 8, gain: 0.9 },
        { time: 21, gain: 0.4 },
      ],
    },
  }
  project.operations = [
    {
      id: 'blend',
      kind: 'effect',
      effect: 'transition',
      params: { style: 'fade', duration: 0.4 },
      start: 0,
      end: 24,
      status: 'applied',
    },
    { id: 'cue', kind: 'caption', text: 'Cue', start: 9.941, end: 12, emphasis: true, status: 'applied' },
    {
      id: 'graphic',
      kind: 'effect',
      effect: 'graphic',
      params: { ...defaults('graphic'), style: 'progress' },
      start: 10,
      end: 11.5,
      status: 'applied',
    },
    { id: 'faster', kind: 'speed', start: 19.8, end: 21.8, value: 1.25, status: 'applied' },
    {
      id: 'colour',
      kind: 'effect',
      effect: 'color',
      params: defaults('color'),
      start: 9.7,
      end: 22,
      status: 'applied',
    },
    { id: 'song', kind: 'music', assetId: song.id, value: 0.35, start: 0, end: 24, status: 'applied' },
    {
      id: 'duck',
      kind: 'effect',
      effect: 'duck',
      params: defaults('duck'),
      start: 0,
      end: 24,
      status: 'applied',
    },
    {
      id: 'sticker',
      kind: 'overlay',
      assetId: gif.id,
      start: 0,
      end: 24,
      status: 'applied',
      layer: {
        track: 1,
        sticker: true,
        scale: 25,
        rotation: 0,
        opacity: 100,
        x: 25,
        y: 75,
        keys: [
          { time: 0, x: 25, y: 75 },
          { time: 24, x: 75, y: 75 },
        ],
      },
    },
  ]
  const timeline = checkProject(project)
  assert.ok(timeline.transitions?.some((v) => v.start < 10 && v.end > 10))
  assert.ok(timeline.clips.some((v) => v.speed !== 1 && v.start < 20 && v.end > 20))
  const bitmap: Record<string, string> = { cue: marker(0, 'white') }
  const pose = marker(0, 'green')
  for (let i = 0; i < 9; i++) bitmap['cue@' + i] = i % 2 ? pose : bitmap.cue
  const bar = [marker(72, 'magenta'), marker(72, 'yellow')]
  graphicCues(timeline).forEach((cue, i) => {
    bitmap[cue.id] = bar[i % 2]
  })

  async function compare(fps: number, selection?: [number, number]) {
    const clock = frameClock(fps)
    const { fromFrame, toFrame } = selection
      ? exportWindow(timeline.duration, fps, selection)
      : { fromFrame: 0, toFrame: clock.frame(timeline.duration) }
    const reference = join(dir, 'reference.mp4'),
      movie = join(dir, 'segmented.mp4')
    const options = { encoding: { ...defaultEncoding, fps }, selection }
    const signal = AbortSignal.timeout(60_000)
    const events: SegmentProgress[] = []
    await render(project, timeline, reference, size, bitmap, () => {}, signal, options)
    await renderDelivery(project, timeline, movie, size, bitmap, () => {}, signal, options, {
      seconds: 10,
      directory: join(dir, 'cache'),
      report: (status) => {
        events.push(status)
      },
    })
    assert.ok(!events.some((s) => s.stage === 'continuous'), JSON.stringify(events))
    assert.ok(
      events.some((s) => s.stage === 'join' && s.completed === 3),
      JSON.stringify(events),
    )
    const audio = (file: string) => ff('-i', file, '-map', '0:a', '-f', 's16le', '-')
    assert.ok(audio(reference).equals(audio(movie)), 'decoded AAC mix differs')
    const video = (file: string) =>
      ff(
        '-i',
        file,
        '-vf',
        'scale=48:32:flags=area',
        '-pix_fmt',
        'rgb24',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        '-',
      )
    const bytes = 48 * 32 * 3
    const full = video(reference),
      cut = video(movie)
    assert.equal(full.length, (toFrame - fromFrame) * bytes)
    assert.equal(cut.length, full.length)
    // Compare interior pixels, allowing for different H.264 prediction and
    // quantization on either side of every new independent keyframe.
    for (let frame = 0; frame < toFrame - fromFrame; frame++) {
      const time = (frame + fromFrame) / clock.fps
      for (const [x, y] of [
        [6, 6],
        [24, 6],
        [42, 6],
        [Math.round(12 + time), 24],
      ]) {
        const offset = frame * bytes + 3 * (48 * y + x)
        const actual = cut.subarray(offset, offset + 3),
          expected = full.subarray(offset, offset + 3)
        assert.ok(
          expected.every((v, i) => Math.abs(v - actual[i]) < 18),
          `${fps} fps frame ${frame + fromFrame} at ${x},${y} expected ${[...expected]}, got ${[...actual]}`,
        )
      }
    }
  }
  await compare(30)
  // The in point falls inside both a transition and an emphasis animation.
  await compare(29.97, [9.96, 22.117])
})

test('seeking into a long single source keeps the NTSC frame phase at both independent GOPs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow phase-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'ntsc.mp4')
  ff(
    '-f',
    'lavfi',
    '-i',
    "color=black:r=30000/1001:d=64:s=64x48,drawbox=c=white:t=fill:enable='mod(n,2)'",
    '-c:v',
    'libx264',
    '-sc_threshold',
    '0',
    '-g',
    '30',
    source,
  )
  const asset = await probe(source)
  const project = blank()
  project.assets = [asset]
  project.sequence = [asset.id]
  project.ranges = [{ in: 0.115, out: 63.9 }]
  const timeline = checkProject(project)
  const signal = AbortSignal.timeout(60_000)
  assert.ok((await seekStart(asset, 60.115, signal)) > 0)
  const selection: [number, number] = [3.113, 62.219]
  const options = { encoding: { ...defaultEncoding, fps: 29.97 }, selection }
  const frame = { width: 64, height: 48 }
  const reference = join(dir, 'full.mp4'),
    movie = join(dir, 'segmented.mp4')
  await render(project, timeline, reference, frame, {}, () => {}, signal, options)
  const events: SegmentProgress[] = []
  await renderDelivery(project, timeline, movie, frame, {}, () => {}, signal, options, {
    seconds: 30,
    directory: join(dir, 'cache'),
    report: (s) => {
      events.push(s)
    },
  })
  assert.ok(
    events.some((s) => s.stage === 'join' && s.completed === 3) &&
      !events.some((s) => s.stage === 'continuous'),
    JSON.stringify(events),
  )
  const clock = (path: string) =>
    ff(
      '-i',
      path,
      '-vf',
      'scale=1:1',
      '-pix_fmt',
      'gray',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      '-',
    ).map((l) => Number(l >= 128))
  const full = clock(reference),
    segmented = clock(movie)
  const { fromFrame, toFrame } = exportWindow(timeline.duration, 29.97, selection)
  assert.equal(full.length, toFrame - fromFrame)
  assert.ok(full.every((v, i) => !i || v !== full[i - 1]))
  assert.deepEqual(full, segmented)
})
