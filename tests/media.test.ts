import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { link, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { compile } from '../src/core/timeline'
import type { Asset, Project } from '../src/core/types'
import { binary, detectSilence, filmstrip, prepare, probe, render } from '../src/desktop/media'

async function workdir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 媒体-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
const size = { width: 240, height: 160 }
const sample = 'samples/veo_sea.mp4'

function project(...assets: Asset[]): Project {
  return {
    version: 1,
    revision: 1,
    name: '导出测试',
    ratio: '16:9',
    assets,
    sequence: assets.filter((a) => a.kind === 'video').map((a) => a.id),
    operations: [],
  }
}

test('probe and prepare a playable video without transcoding, publish before peaks', async (t) => {
  const dir = await workdir(t)
  const asset = await probe(sample)
  assert.equal(asset.kind, 'video')
  assert.equal(asset.hasAudio, true)
  let early = 0
  const prepared = await prepare(asset, dir, undefined, (preview) => {
    assert.equal(preview.path, asset.path)
    assert.match(preview.poster!, /^data:image\/jpeg;base64,/)
    assert.equal(preview.peaks, undefined)
    early++
  })
  assert.equal(early, 1)
  assert.equal(prepared.peaks?.length, 1024)
  assert.equal(Math.max(...prepared.peaks!), 1)
  assert.deepEqual(await prepare(structuredClone(asset), dir), prepared)
})

test('incompatible silent video gets a reusable MP4 proxy and no silence edits', async (t) => {
  const dir = await workdir(t)
  const src = join(dir, '无音轨 & 录屏.mov')
  ff('-f', 'lavfi', '-i', 'testsrc2=s=240x320:r=25:d=1', '-c:v', 'mpeg4', src)
  const asset = await probe(src)
  const first = await prepare(asset, dir)
  assert.notEqual(first.path, asset.path)
  assert.equal(first.peaks, undefined)
  const proxy = await probe(first.path)
  assert.deepEqual([proxy.width, proxy.height, proxy.hasAudio], [240, 320, false])
  assert.deepEqual(await detectSilence(asset), [])
  const { mtimeMs } = await stat(first.path)
  const again = await prepare(await probe(src), dir)
  assert.equal(again.path, first.path)
  assert.equal((await stat(again.path)).mtimeMs, mtimeMs)
})

test('filmstrip seeks eight frames in order, caches by source and tolerates a single-frame clip', async (t) => {
  const dir = await workdir(t)
  const src = join(dir, '竖屏.mp4')
  const cache = join(dir, 'cache')
  const signal = AbortSignal.timeout(30_000)
  ff('-f', 'lavfi', '-i', 'nullsrc=s=180x320:r=8:d=1,geq=lum=20+25*N:cb=128:cr=128', '-c:v', 'libx264', src)
  const strip = await filmstrip(src, 1, cache, signal)
  assert.match(strip!, /^data:image\/jpeg;base64,/)
  const jpeg = Buffer.from(strip!.split(',')[1], 'base64')
  const pixels = execFileSync(
    binary('ffmpeg'),
    ['-v', 'error', '-i', 'pipe:0', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'],
    { input: jpeg },
  )
  assert.equal(pixels.length, 1024 * 72)
  for (let x = 192; x < 1024; x += 128) assert.ok(pixels[x] > pixels[x - 128] + 10)
  const file = join(cache, (await readdir(cache))[0])
  const { mtimeMs } = await stat(file)
  assert.equal(await filmstrip(src, 1, cache, signal), strip)
  assert.equal((await stat(file)).mtimeMs, mtimeMs)
  ff('-y', '-f', 'lavfi', '-i', 'color=red:s=320x160:r=24', '-frames:v', '1', '-c:v', 'libx264', src)
  const tiny = await filmstrip(src, 1 / 24, cache, signal)
  assert.ok(tiny && tiny !== strip)
  await assert.rejects(filmstrip(src, 1, cache, AbortSignal.abort()), { name: 'AbortError' })
})

test('silence detector leaves margins at both ends of a quiet gap', async (t) => {
  const dir = await workdir(t)
  const path = join(dir, '停顿.wav')
  ff('-f', 'lavfi', '-i', 'sine=d=2', '-af', "volume=0:enable='between(t,0.5,1.5)'", path)
  const audio = await probe(path)
  assert.equal(audio.kind, 'audio')
  const gaps = await detectSilence(audio)
  assert.equal(gaps.length, 1)
  assert.ok(Math.abs(gaps[0].start - 0.6) < 0.04)
  assert.ok(Math.abs(gaps[0].end - 1.4) < 0.04)
})

test('cuts retain the frame on screen across sparse CFR and variable frame-rate gaps', async (t) => {
  const dir = await workdir(t)
  for (const rate of ['1/3', '10']) {
    const vfr = rate === '10'
    const src = join(dir, vfr ? 'recording.mp4' : 'slides.mp4')
    const filter =
      "drawbox=color=white:t=fill:enable='gte(t,3)'" + (vfr ? ",select='not(between(t,0.5,2.99))'" : '')
    ff(
      '-f',
      'lavfi',
      '-i',
      `color=black:s=240x160:r=${rate}:d=6`,
      '-vf',
      filter,
      '-fps_mode',
      'vfr',
      '-c:v',
      'libx264',
      src,
    )
    const p = project(await probe(src))
    p.operations = [
      { id: 'head', kind: 'cut', start: 0, end: 1.5, status: 'applied' },
      { id: 'skip', kind: 'cut', start: 2.5, end: 2.8, status: 'applied' },
      { id: 'tail', kind: 'cut', start: 3.5, end: p.assets[0].duration, status: 'applied' },
    ]
    const dest = src + '.out.mp4'
    await render(p, compile(p), dest, size, {}, () => {}, AbortSignal.timeout(30_000))
    const pixels = ff('-i', dest, '-vf', 'scale=2:2,format=gray', '-f', 'rawvideo', '-')
    assert.equal(pixels.length, 51 * 4)
    // First cut sits entirely within a held frame. The next cut crosses
    // the change from black to white at 1.2 seconds of output time.
    assert.ok(pixels.subarray(0, 36 * 4).every((v) => v < 10))
    assert.ok(pixels.subarray(36 * 4).every((v) => v > 240))
  }
})

test('late MP4 cuts match sequential decoding for shared clips and a future VFR keyframe', async (t) => {
  const dir = await workdir(t)
  const signal = AbortSignal.timeout(30_000)
  for (const gap of [false, true]) {
    const src = join(dir, gap ? 'gap.mp4' : 'regular.mp4')
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=160x96:r=10:d=38',
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0.1*sin(337*2*PI*t)|0.1*sin(463*2*PI*t):s=48000:d=38',
      '-vf',
      gap ? "select='not(between(t,20,35.1))'" : 'null',
      '-fps_mode',
      'vfr',
      '-c:v',
      'libx264',
      '-g',
      '30',
      '-force_key_frames',
      '35.2',
      '-c:a',
      'aac',
      src,
    )
    // A different extension exercises the sequential path on identical bytes.
    const reference = src + '.mkv'
    await link(src, reference)
    const cut = async (file: string) => {
      const p = project(await probe(file))
      p.operations = [
        { id: 'head', kind: 'cut', start: 0, end: 34.35, status: 'applied' },
        { id: 'skip', kind: 'cut', start: 35.8, end: 36.25, status: 'applied' },
        { id: 'tail', kind: 'cut', start: 37, end: p.assets[0].duration, status: 'applied' },
      ]
      const out = file + '.out.mp4'
      await render(p, compile(p), out, size, {}, () => {}, signal)
      return {
        picture: ff('-i', out, '-vf', 'scale=16:10,format=gray', '-f', 'rawvideo', '-'),
        sound: ff('-i', out, '-f', 's16le', '-'),
      }
    }
    const actual = await cut(src)
    const expected = await cut(reference)
    assert.equal(actual.picture.length, 66 * 160)
    assert.ok(actual.picture.equals(expected.picture), 'all source timestamps preserved')
    assert.ok(actual.sound.equals(expected.sound), 'stereo sample alignment preserved')
  }
})

test('render maps cuts, retiming, silence, caption boundaries and looping music to output time', async (t) => {
  const dir = await workdir(t)
  const src = join(dir, '黑场.mp4')
  const song = join(dir, 'music.wav')
  const dest = join(dir, '成片.mp4')
  ff('-f', 'lavfi', '-i', 'color=black:s=320x240:r=25:d=2', '-c:v', 'libx264', src)
  ff('-f', 'lavfi', '-i', 'sine=d=0.25', song)
  const png = (color: string) =>
    'data:image/png;base64,' +
    ff(
      '-f',
      'lavfi',
      '-i',
      `color=${color}:s=240x160:d=1,format=${color === 'white' ? 'rgb24' : 'rgba'}`,
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      '-',
    ).toString('base64')
  const music = await probe(song)
  const p = project(await probe(src), await probe(sample), music)
  p.operations = [
    { id: 'cut', kind: 'cut', start: 0.5, end: 1, status: 'applied' },
    { id: 'cap', kind: 'caption', text: '字幕', start: 1, end: 1.5, status: 'applied' },
    { id: 'overlay', kind: 'caption', text: '覆盖', start: 1.15, end: 1.35, status: 'applied' },
    { id: 'zoom', kind: 'zoom', value: 1.5, start: 2, end: 3, status: 'applied' },
    { id: 'slow', kind: 'speed', value: 0.25, start: 2, end: 2.5, status: 'applied' },
    { id: 'fast', kind: 'speed', value: 4, start: 2.5, end: 4.5, status: 'applied' },
    { id: 'music', kind: 'music', assetId: music.id, value: 0.5, start: 1, end: 2, status: 'applied' },
    { id: 'end', kind: 'cut', start: 4.5, end: 2 + p.assets[1].duration, status: 'applied' },
  ]
  const timeline = compile(p)
  const progress: number[] = []
  await render(
    p,
    timeline,
    dest,
    size,
    { cap: png('white'), overlay: png('black@0') },
    (value) => progress.push(value),
    AbortSignal.timeout(30_000),
  )
  assert.equal(progress[0], 0)
  assert.equal(progress.at(-1), 1)
  assert.ok(progress.some((v) => v > 0 && v < 1))
  const result = await probe(dest)
  assert.ok(Math.abs(result.duration - 4) <= 1 / 30)
  assert.deepEqual([result.width, result.height, result.fps, result.hasAudio], [240, 160, 30, true])
  const pixel = (time: string) =>
    ff(
      '-ss',
      time,
      '-i',
      dest,
      '-frames:v',
      '1',
      '-vf',
      'scale=1:1',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-',
    )[0]
  assert.ok(pixel('0.2') < 10)
  assert.ok(pixel('0.6') > 230)
  assert.ok(pixel('0.7') < 10)
  assert.ok(pixel('0.9') > 230)
  assert.ok(pixel('1.2') < 10)
  const samples = ff('-i', dest, '-ac', '1', '-ar', '8000', '-f', 'u8', '-')
  const peak = (at: number) => Math.max(...samples.subarray(at * 8000, at * 8000 + 800))
  assert.ok(peak(0.1) <= 129)
  assert.ok(peak(1.2) >= 132)
})

test('protect inputs and remove partial output on cancellation', async (t) => {
  const dir = await workdir(t)
  const src = join(dir, 'source.mp4')
  const alias = join(dir, 'alias.mp4')
  const existing = join(dir, 'saved.mp4')
  ff('-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=25:d=2', '-c:v', 'libx264', src)
  await link(src, alias)
  await writeFile(existing, 'previous')
  const p = project(await probe(src))
  const controller = new AbortController()
  const run = (path: string, onProgress: (progress: number) => void) =>
    render(p, compile(p), path, size, {}, onProgress, controller.signal)
  await assert.rejects(
    run(alias, () => {}),
    /原始素材/,
  )
  await assert.rejects(
    run(existing, (value) => {
      if (value > 0) controller.abort()
    }),
    { name: 'AbortError' },
  )
  assert.equal(await readFile(existing, 'utf8'), 'previous')
  assert.deepEqual((await readdir(dir)).sort(), ['alias.mp4', 'saved.mp4', 'source.mp4'])
})

function captionPng(gray: number, geometry = '240x160') {
  const color = gray.toString(16).padStart(2, '0').repeat(3)
  const png = ff(
    '-f',
    'lavfi',
    '-i',
    `color=0x${color}:s=${geometry},format=rgba`,
    '-frames:v',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2pipe',
    '-',
  )
  return 'data:image/png;base64,' + png.toString('base64')
}

test('emphasized captions use nine output frames, resume after overlap and stop at cue boundaries', async (t) => {
  const dir = await workdir(t)
  const src = join(dir, '原片.mp4')
  const dest = join(dir, '弹入.mp4')
  ff('-f', 'lavfi', '-i', 'color=black:s=240x160:r=24:d=2', '-c:v', 'libx264', src)
  const p = project(await probe(src))
  const timeline = compile(p)
  timeline.captions = [
    { id: 'full', text: '完整', emphasis: true, start: 0.01, end: 0.46 },
    { id: 'hidden', text: '中途被遮盖', emphasis: true, start: 0.52, end: 1.17 },
    { id: 'plain', text: '普通字幕', start: 0.61, end: 0.71 },
    { id: 'short', text: '两帧', emphasis: true, start: 0.973, end: 1.045 },
    { id: 'none', text: '不到一帧', emphasis: true, start: 1.205, end: 1.207 },
    { id: 'tail', text: '片尾', emphasis: true, start: 1.82, end: 2 },
  ]
  // Different gray levels encode each pose, so a skipped, duplicated or
  // restarted frame is detectable in the actual H.264 result.
  const poses = Array.from({ length: 9 }, (_, n) => captionPng(20 * (n + 1)))
  const still = captionPng(200)
  const images: Record<string, string> = { plain: captionPng(240) }
  for (const cue of timeline.captions) {
    if (!cue.emphasis || cue.id === 'none') continue
    images[cue.id] = still
    poses.forEach((png, n) => {
      images[`${cue.id}@${n}`] = png
    })
  }
  await render(p, timeline, dest, size, images, () => {}, AbortSignal.timeout(30_000))
  const pixels = ff('-i', dest, '-vf', 'scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
  assert.equal(pixels.length, 60)
  const expected = new Array<number>(60).fill(0)
  for (const [start, end] of [
    [1, 14],
    [16, 36],
    [30, 32],
    [55, 60],
  ]) {
    for (let frame = start; frame < end; frame++) expected[frame] = Math.min(200, (frame - start + 1) * 20)
  }
  // The authored 30 fps intro should last 300 ms at other frame rates.
  const cue = timeline.captions[0]
  timeline.captions = [cue]
  for (const label of [24, 29.97, 60]) {
    const fps = label === 29.97 ? 30000 / 1001 : label
    await render(p, timeline, dest, size, images, () => {}, AbortSignal.timeout(30000), {
      encoding: { codec: 'h264', quality: 'high', fps: label },
    })
    const frames = ff(
      '-i',
      dest,
      '-vf',
      'scale=1:1',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-',
    )
    assert.equal(frames.length, Math.round(2 * fps))
    frames.forEach((level, i) => {
      const n = Math.floor(((i - Math.ceil(cue.start * fps)) * 30) / fps + 1e-7)
      const value = i / fps < cue.start || i / fps >= cue.end ? 0 : Math.min(200, (n + 1) * 20)
      assert.ok(Math.abs(level - value) < 6, `fps ${label}, frame ${i}: expected ${value}, got ${level}`)
    })
  }
  expected.fill(240, 19, 22)
  expected.forEach((value, frame) => {
    assert.ok(Math.abs(pixels[frame] - value) < 6, `frame ${frame}: expected ${value}, got ${pixels[frame]}`)
  })
})

test('invalid or canceled emphasis frames leave no staging files and preserve the previous export', async (t) => {
  const dir = await workdir(t)
  const dest = join(dir, 'existing.mp4')
  await writeFile(dest, 'previous')
  const p = project(await probe(sample))
  const timeline = compile(p)
  timeline.captions = [{ id: 'cue', text: '重点', emphasis: true, start: 0, end: 0.5 }]
  const controller = new AbortController()
  const run = (images: Record<string, string>) =>
    render(p, timeline, dest, size, images, () => {}, controller.signal)
  const png = captionPng(200)
  await assert.rejects(run({ cue: png, 'cue@0': png }), /缺少字幕图像/)
  await assert.rejects(run({ cue: png, 'cue@0': captionPng(200, '32x32') }), /尺寸或格式/)
  await assert.rejects(
    run({
      cue: png,
      'cue@0': png,
      get 'cue@1'() {
        controller.abort()
        return png
      },
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(await readdir(dir), ['existing.mp4'])
  assert.equal(await readFile(dest, 'utf8'), 'previous')
})

test('muted B-roll follows the output clock, fades through black below captions and keeps the main sound', async (t) => {
  const dir = await workdir(t)
  const base = join(dir, '主画面.mp4')
  const insert = join(dir, '补充镜头.mp4')
  const dest = join(dir, '转场.mp4')
  for (const [path, video, frequency] of [
    [base, 'color=gray:s=240x160:r=30:d=3', '440'],
    [insert, 'color=white:s=100x160:r=24:d=2,drawbox=color=black:t=fill:enable=lt(t\\,0.2)', '1200'],
  ]) {
    ff(
      '-f',
      'lavfi',
      '-i',
      video,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${frequency}:d=3`,
      '-shortest',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      path,
    )
  }
  const extra = await probe(insert)
  const p = project(await probe(base))
  p.assets.push(extra)
  const timeline = compile(p)
  timeline.overlays = [{ id: 'b', assetId: extra.id, start: 0.5, end: 2.5 }]
  timeline.fades = [{ id: 'f', start: 1, end: 2 }]
  timeline.captions = [{ id: 'caption', text: '标题', start: 1.4, end: 1.6 }]
  const caption = ff(
    '-f',
    'lavfi',
    '-i',
    'color=black@0:s=240x160,format=rgba,drawbox=x=0:y=0:w=30:h=ih:color=white:t=fill:replace=1',
    '-frames:v',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2pipe',
    '-',
  )
  await render(
    p,
    timeline,
    dest,
    size,
    { caption: 'data:image/png;base64,' + caption.toString('base64') },
    () => {},
    AbortSignal.timeout(30_000),
  )
  const pixels = ff('-i', dest, '-vf', 'scale=240:1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
  const sample = (frame: number, x = 120) => pixels[frame * 240 + x]
  assert.equal(pixels.length, 90 * 240)
  assert.ok(Math.abs(sample(14) - 128) < 5)
  assert.ok(sample(15) < 5) // starts with the first frame of the insert
  assert.ok(sample(25) > 250 && sample(25, 10) < 5) // pillarbox hides the main video
  for (let frame = 30; frame <= 60; frame++) {
    const expected = Math.abs(45 - frame) * 17
    assert.ok(Math.abs(sample(frame) - expected) < 6, `fade at frame ${frame}`)
  }
  assert.ok(sample(45, 10) > 250) // caption remains white at the black midpoint
  assert.ok(sample(74) > 250 && Math.abs(sample(75) - 128) < 5)

  const audio = ff('-i', dest, '-ac', '1', '-ar', '8000', '-f', 'u8', '-')
  const strength = (frequency: number) => {
    let a = 0,
      b = 0
    for (let i = 8000; i < 16000; i++) {
      const angle = (2 * Math.PI * frequency * i) / 8000
      a += (audio[i] - 128) * Math.cos(angle)
      b += (audio[i] - 128) * Math.sin(angle)
    }
    return Math.hypot(a, b) / 8000
  }
  assert.ok(strength(440) > 2 && strength(1200) < 0.5)
})

test('centered motion multiplies static zoom and advances linearly on the retimed clip', async (t) => {
  const dir = await workdir(t)
  const src = join(dir, '推镜.mp4')
  const dest = join(dir, '动画.mp4')
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=black:s=240x160:r=24:d=2,drawbox=x=80:y=0:w=80:h=ih:color=white:t=fill',
    '-c:v',
    'libx264',
    src,
  )
  const p = project(await probe(src))
  p.operations = [
    { id: 'zoom', kind: 'zoom', value: 1.2, start: 0.5, end: 2, status: 'applied' },
    { id: 'speed', kind: 'speed', value: 0.5, start: 0.5, end: 2, status: 'applied' },
    { id: 'move', kind: 'motion', value: 1.5, start: 0.5, end: 2, status: 'applied' },
    { id: 'quieter', kind: 'volume', value: 0.4, start: 1, end: 1.5, status: 'applied' },
  ]
  const timeline = compile(p)
  assert.deepEqual(timeline.clips[2].motionRange, { start: 0.5, end: 3.5 })
  await render(p, timeline, dest, size, {}, () => {}, AbortSignal.timeout(30_000))
  const pixels = ff('-i', dest, '-vf', 'scale=240:1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
  assert.equal(pixels.length, 105 * 240)
  for (const frame of [0, 14, 15, 37, 44, 45, 60, 74, 75, 82, 104]) {
    const row = pixels.subarray(frame * 240, (frame + 1) * 240)
    const width = row.reduce((sum, value) => sum + value / 255, 0)
    const expected = frame < 15 ? 80 : 96 * (1 + (0.5 * (frame - 15)) / 90)
    assert.ok(Math.abs(width - expected) < 1.5, `zoom width at frame ${frame}`)
    const center = (row.findIndex((v) => v > 128) + row.findLastIndex((v) => v > 128)) / 2
    assert.ok(Math.abs(center - 119.5) < 1.5)
  }
})
