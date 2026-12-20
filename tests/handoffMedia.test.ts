import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { defaults } from '../src/core/effects'
import { defaultChannel, HZ } from '../src/core/mixer'
import { renderMaster, renderStems } from '../src/desktop/handoffMedia'
import { binary, probe, render } from '../src/desktop/media'

const size = { width: 160, height: 90 }
const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args], { maxBuffer: 8 * 1024 * 1024 })
const info = (file: string, ...args: string[]) =>
  JSON.parse(
    execFileSync(binary('ffprobe'), ['-v', 'error', '-of', 'json', ...args, file], { encoding: 'utf8' }),
  )
const pcm = (path: string) => ff('-i', path, '-map', '0:a:0', '-f', 's24le', '-')
const idle = () => {}
const timeout = () => AbortSignal.timeout(60_000)
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'Cutflow #交接-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const shot = join(dir, '主素材.mov')
  const wav = join(dir, '录音.wav')
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=160x90:r=30:d=3',
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:r=44100:d=3',
    '-c:v',
    'libx264',
    '-c:a',
    'pcm_s16le',
    shot,
  )
  ff('-f', 'lavfi', '-i', 'sine=f=880:r=48000:d=1', wav)
  const project = blank()
  const [main, take] = await Promise.all([probe(shot), probe(wav)])
  project.fps = 29.97
  project.assets = [main, take]
  project.sequence = [main.id]
  project.operations = [
    { id: 'mute', kind: 'volume', start: 1, end: 2, status: 'applied', value: 0 },
    {
      id: 'dialogue',
      kind: 'music',
      assetId: take.id,
      start: 1,
      end: 2,
      status: 'applied',
      value: 0.8,
      detached: true,
    },
    { id: 'music', kind: 'music', assetId: take.id, start: 0.75, end: 2.25, status: 'applied', value: 0.5 },
  ]
  project.mixer = {
    music: {
      ...defaultChannel(),
      keys: [
        { time: 0.75, gain: 0 },
        { time: 1, gain: 1 },
      ],
    },
  }
  return { dir, project, shot }
}

test('ProRes 422 and HQ masters use the project clock and the full post-effect WAV mix', async (t) => {
  const { dir, project } = await fixture(t)
  for (const effect of ['duck', 'voice', 'loudness'] as const)
    project.operations.push({
      id: effect,
      kind: 'effect',
      effect,
      start: 0,
      end: 3,
      status: 'applied',
      params: defaults(effect),
    })
  const timeline = checkProject(project)
  const names = await renderStems(project, timeline, dir, idle, timeout())
  assert.equal(names[0], 'mix.wav')
  const mix = pcm(join(dir, names[0]))
  assert.equal(mix.length, HZ * 3 * 6)
  assert.ok(mix.some(Boolean))
  for (const profile of ['422', 'hq'] as const) {
    const master = join(dir, profile + '.mov')
    await renderMaster(project, timeline, master, size, {}, idle, timeout(), profile)
    const [v, a] = info(master, '-show_streams').streams
    assert.equal(v.codec_name, 'prores')
    assert.equal(v.codec_tag_string, profile === 'hq' ? 'apch' : 'apcn')
    assert.equal(v.pix_fmt, 'yuv422p10le')
    assert.equal(v.avg_frame_rate, '30000/1001')
    assert.equal(v.nb_frames, '90')
    assert.equal(a.codec_name, 'pcm_s24le')
    assert.ok(pcm(master).equals(mix))
  }
})

test('audio stems keep real sample placement, clip mutes and gain automation without global effects', async (t) => {
  const { dir, project } = await fixture(t)
  const timeline = checkProject(project)
  const old = structuredClone(timeline)
  const progress: number[] = []
  const names = await renderStems(project, timeline, dir, (n) => progress.push(n), timeout())
  assert.deepEqual(timeline, old)
  assert.deepEqual(names, ['mix.wav', 'sound.wav', 'recording.wav', 'music.wav'])
  assert.ok(progress.every((n, i) => !i || n >= progress[i - 1]))
  assert.equal(progress.at(-1), 1)
  const [mix, sound, recording, music] = names.map((n) => pcm(join(dir, n)))
  const live = (b: Buffer, start: number, end: number) =>
    b.subarray(start * HZ * 6, end * HZ * 6).some(Boolean)
  assert.ok(!live(sound, 1, 2) && live(sound, 0, 1) && live(sound, 2, 3))
  assert.ok(!live(recording, 0, 1) && live(recording, 1, 2) && !live(recording, 2, 3))
  assert.ok(!live(music, 0, 0.75) && live(music, 0.75, 1) && live(music, 2, 2.25) && !live(music, 2.25, 3))
  let max = 0
  for (let i = 0; i < mix.length; i += 3) {
    const sum = sound.readIntLE(i, 3) + recording.readIntLE(i, 3) + music.readIntLE(i, 3)
    max = Math.max(max, Math.abs(mix.readIntLE(i, 3) - sum))
  }
  assert.ok(max <= 3, 'recombined 24-bit PCM error ' + max)
})

test('a muted one-frame project keeps the exact PCM length and only the master needs caption bitmaps', async (t) => {
  const { dir, project } = await fixture(t)
  project.fps = 23.976
  project.ranges = [{ in: 0, out: 0.044 }]
  project.mixer = { sound: { ...defaultChannel(), muted: true } }
  project.operations = [
    { id: 'mark', kind: 'caption', start: 0, end: 0.044, text: '测试', status: 'applied' },
  ]
  const timeline = checkProject(project)
  const names = await renderStems(project, timeline, dir, idle, timeout())
  assert.deepEqual(names, ['mix.wav'])
  const mix = pcm(join(dir, 'mix.wav'))
  assert.equal(mix.length, Math.round(0.044 * HZ) * 6)
  assert.ok(!mix.some(Boolean))
  const master = join(dir, 'one.mov')
  const mark =
    'data:image/png;base64,' +
    ff(
      '-f',
      'lavfi',
      '-i',
      'color=red:s=160x90,format=rgba',
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      '-',
    ).toString('base64')
  await renderMaster(project, timeline, master, size, { mark }, idle, timeout(), '422')
  const pixel = ff('-i', master, '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  assert.equal(pixel.length, 3)
  assert.ok(pixel[0] > 220 && pixel[1] < 25 && pixel[2] < 25)
  assert.ok(pcm(master).equals(mix))
})

test('solo excludes hidden buses, safe publication never overwrites and cancellation leaves no partial master', async (t) => {
  const { dir, project, shot } = await fixture(t)
  project.mixer = { recording: { ...defaultChannel(), solo: true } }
  const timeline = checkProject(project)
  const saved = await readFile(shot)
  const master = join(dir, 'new.mov')
  const stop = new AbortController()
  await assert.rejects(
    renderMaster(project, timeline, master, size, {}, () => stop.abort(), stop.signal, '422'),
    { name: 'AbortError' },
  )
  assert.deepEqual((await readdir(dir)).sort(), ['主素材.mov', '录音.wav'].sort())
  await assert.rejects(renderMaster(project, timeline, shot, size, {}, idle, timeout(), '422'), /原始素材/)
  assert.ok((await readFile(shot)).equals(saved))
  await writeFile(master, 'old')
  await assert.rejects(renderMaster(project, timeline, master, size, {}, idle, timeout(), 'hq'), /已存在/)
  assert.equal(await readFile(master, 'utf8'), 'old')
  const names = await renderStems(project, timeline, dir, idle, timeout())
  assert.deepEqual(names, ['mix.wav', 'recording.wav'])
  assert.ok(pcm(join(dir, names[0])).equals(pcm(join(dir, names[1]))))
})

test('picture-only exports force frame-accurate shot boundaries at fractional rates', async (t) => {
  const { dir, project } = await fixture(t)
  const timeline = checkProject(project)
  const dest = join(dir, 'picture.mp4')
  const picture = (keyframes: number[]) =>
    render(project, timeline, dest, size, {}, idle, timeout(), { track: 'video', keyframes })
  await assert.rejects(picture([90]), /切点/)
  await picture([61, 17, 61, 89])
  const frames = info(dest, '-select_streams', 'v', '-show_entries', 'frame=key_frame').frames
  for (const i of [0, 17, 61, 89]) assert.equal(frames[i].key_frame, 1)
})
