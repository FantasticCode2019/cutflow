import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { blank, checkProject } from '../src/core/document'
import { frameClock } from '../src/core/encoding'
import type { QueueRequest } from '../src/core/exportQueue'
import { exportWindow } from '../src/core/exportRange'
import type { Asset, Project } from '../src/core/types'
import { batchExport, proof } from '../src/desktop/delivery'
import { ExportQueue } from '../src/desktop/exportQueue'
import { binary, probe, render } from '../src/desktop/media'
import { movieSources, renderInputs } from '../src/desktop/media/renderInputs'
import { makeOffline } from '../src/desktop/offlineMedia'
import { mediaFingerprint } from '../src/desktop/projectMedia'

const ff = (...args: string[]) => execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args])
const signal = () => AbortSignal.timeout(20_000)
const noop = () => {}
const size = { width: 160, height: 90 }
const missing = (name: string, duration = 2) =>
  makeOffline({ path: 'C:\\旧素材\\' + name, duration, fingerprint: 'a'.repeat(64) } as Asset)

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-offline-render-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '在线.mov')
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=160x90:r=60:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=f=380:r=48000:d=1',
    '-c:v',
    'libx264',
    '-c:a',
    'pcm_s16le',
    path,
  )
  const online = await probe(path)
  online.fingerprint = await mediaFingerprint(path)
  const before = missing('前段.mp4', 10800.143)
  const after = missing('后段.mp4')
  const project: Project = {
    ...blank(),
    assets: [before, online, after],
    sequence: [before.id, online.id, after.id],
  }
  const selection: [number, number] = [before.duration + 0.1, before.duration + 0.65]
  return { dir, project, before, after, online, selection }
}

test('compiled selection reports every missing shot, B-roll, camera and soundtrack but excludes inactive edits', async (t) => {
  const { dir, project: p, online, selection, before, after } = await fixture(t)
  const [overlay, camera, bed, disabled] = ['标识.mp4', '机位.mov', '配乐.wav', '停用.mp4'].map((n) =>
    missing(n),
  )
  p.assets.push(overlay, camera, bed, disabled)
  const active = { start: selection[0], end: selection[1], status: 'applied' as const }
  p.operations = [
    { ...active, kind: 'overlay', id: 'logo', assetId: overlay.id },
    { ...active, kind: 'effect', effect: 'camera', params: { offset: 0 }, id: 'cam', assetId: camera.id },
    { ...active, kind: 'music', value: 0.5, id: 'bed', assetId: bed.id },
    { ...active, kind: 'overlay', id: 'unused', assetId: disabled.id, status: 'disabled' },
  ]
  const timeline = checkProject(p)
  assert.throws(
    () => movieSources(p.assets, timeline, 30),
    /全片.*前段.mp4.*后段.mp4.*标识.mp4.*机位.mov.*配乐.wav$/,
  )
  assert.throws(
    () => movieSources(p.assets, timeline, 30, selection),
    /选区.* · 标识.mp4、机位.mov、配乐.wav$/,
  )
  const dest = join(dir, '原文件.mp4')
  await writeFile(dest, 'keep')
  await assert.rejects(render(p, timeline, dest, size, {}, noop, signal(), { selection }), /标识.*机位.*配乐/)
  await assert.rejects(proof(p, dir, {}, noop, signal(), 'current', 720, selection), /标识.*机位.*配乐/)
  assert.equal(await readFile(dest, 'utf8'), 'keep')
  assert.deepEqual((await readdir(dir)).sort(), [online.name, '原文件.mp4'].sort())
  p.operations = [
    { kind: 'cut', id: 'first', start: 0, end: before.duration, status: 'applied' },
    {
      kind: 'cut',
      id: 'last',
      start: before.duration + 1,
      end: before.duration + 1 + after.duration,
      status: 'applied',
    },
    p.operations[3],
  ]
  assert.deepEqual(movieSources(p.assets, checkProject(p), 30), [online])
})

test('a selected online shot between missing files keeps its phase without decoding a three-hour prefix', async (t) => {
  const { dir, project: p, before, after, online, selection } = await fixture(t)
  const bed = missing('音乐.wav')
  const b = before.duration
  p.assets.push(bed)
  p.operations = [
    { kind: 'overlay', id: 'logo', start: b - 0.5, end: b, status: 'applied', assetId: after.id },
    { kind: 'music', id: 'bed', start: b - 0.5, end: b, status: 'applied', value: 0.5, assetId: bed.id },
    {
      kind: 'effect',
      id: 'cam',
      start: b + 1,
      end: b + 1.5,
      status: 'applied',
      effect: 'camera',
      params: { offset: 0 },
      assetId: before.id,
    },
  ]
  for (const label of [30, 29.97, 59.94, 53]) {
    p.fps = label
    const timeline = checkProject(p)
    const clock = frameClock(label)
    const window = exportWindow(timeline.duration, label, selection)
    const scope = renderInputs(p.assets, timeline, clock, window)
    assert.deepEqual([...scope.ids], [online.id])
    assert.ok(window.fromFrame - scope.origin < 2 * clock.fps)
    const path = join(dir, label + '.mp4')
    await writeFile(path, 'prior output')
    await render(p, timeline, path, size, {}, noop, signal(), { selection })
    const info = await probe(path)
    assert.ok(info.hasAudio)
    assert.ok(Math.abs(info.duration - (window.toFrame - window.fromFrame) / clock.fps) < 0.01)
    const pcm = ff('-i', path, '-ac', '1', '-ar', '48000', '-f', 's16le', '-')
    const source = ff('-i', online.path, '-ac', '1', '-ar', '48000', '-f', 's16le', '-')
    const first = Math.round((window.fromFrame * 48000) / clock.fps) - Math.round(b * 48000)
    let error = 0,
      power = 0
    for (let i = 1024; i < 20000; i++) {
      // FFmpeg maps mono to stereo with a -3 dB center pan.
      const expected = source.readInt16LE(2 * (first + i)) * Math.SQRT1_2
      error += (pcm.readInt16LE(2 * i) - expected) ** 2
      power += expected ** 2
    }
    assert.ok(power > 0 && error / power < 0.025, label + ' audio error ' + error / power)
    const frame = (file: string, index: number) =>
      ff(
        '-i',
        file,
        '-vf',
        'trim=start_frame=' + index + ',scale=32:18',
        '-frames:v',
        '1',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        '-',
      )
    const actual = frame(path, 0)
    const expected = frame(online.path, Math.floor(((window.fromFrame - clock.frame(b)) * 60) / clock.fps))
    const diff = actual.reduce((n, v, i) => n + Math.abs(v - expected[i]), 0) / expected.length
    assert.ok(diff < 4, label + ' pixel error ' + diff)
    const preview = await proof(p, dir, {}, noop, signal(), 'current', 720, selection)
    assert.ok((await probe(preview)).hasAudio)
  }
})

test('a fade and alternate camera spanning the offline boundary keep their original phase', async (t) => {
  const { project: p, dir, online, before } = await fixture(t)
  p.assets = [{ ...online, id: before.id }, online]
  p.sequence = [before.id, online.id]
  p.operations = [
    { id: 'fade', kind: 'fade', status: 'applied', start: 0, end: 1.9 },
    {
      id: 'cam',
      kind: 'effect',
      effect: 'camera',
      assetId: online.id,
      status: 'applied',
      start: 0.8,
      end: 1.4,
      params: { offset: 0.2 },
    },
  ]
  const selection: [number, number] = [1.1, 1.8]
  const pixels = async (name: string) => {
    const path = join(dir, name)
    await render(p, checkProject(p), path, size, {}, noop, signal(), { selection })
    return ff('-i', path, '-vf', 'scale=32:18', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  }
  const master = await pixels('master.mp4')
  p.assets[0] = { ...before, duration: 1 }
  const part = await pixels('partial.mp4')
  assert.equal(part.length, master.length)
  const diff = part.reduce((n, v, i) => n + Math.abs(v - master[i]), 0) / master.length
  assert.ok(diff < 2, 'pixel error ' + diff)
})

test('a crossfade needs both sources and the retained transition indices are local to the online shots', async (t) => {
  const { project: p, dir, online, before } = await fixture(t)
  before.duration = 2
  p.sequence.splice(2, 0, online.id)
  p.operations = [
    {
      kind: 'effect',
      effect: 'transition',
      id: 'tr',
      status: 'applied',
      start: 0,
      end: 6,
      params: { style: 'fade', duration: 0.3 },
    },
    { kind: 'volume', id: 'within', start: 2.85, end: 3.15, status: 'applied', value: 0.7 },
  ]
  const timeline = checkProject(p)
  const [a, b, c] = timeline.transitions!
  assert.throws(() => movieSources(p.assets, timeline, 30, [a.start, a.end]), /前段.mp4/)
  assert.throws(() => movieSources(p.assets, timeline, 30, [c.start, c.end]), /后段.mp4/)
  const selection: [number, number] = [b.start + 0.2, b.end]
  assert.deepEqual(movieSources(p.assets, timeline, 30, selection), [online])
  const scope = renderInputs(
    p.assets,
    timeline,
    frameClock(30),
    exportWindow(timeline.duration, 30, selection),
  )
  const transition = scope.timeline.transitions![0]
  assert.equal(Math.round((transition.end - transition.start) * 30), 9)
  await render(p, timeline, join(dir, 'blend.mp4'), size, {}, noop, signal(), { selection })
})

test('offline placeholders never enter queue inputs or selected library batches', async (t) => {
  const { dir, project, online, selection, before } = await fixture(t)
  const queue = new ExportQueue(noop, join(dir, 'queue'))
  try {
    await queue.ready
    const request: QueueRequest = { project, mode: 'movie', platform: 'current', quality: 720, frames: {} }
    const target = join(dir, 'queued.mp4')
    await assert.rejects(queue.enqueue(request, target), /前段.*后段/)
    const batch = { ...request, mode: 'batch' as const }
    await assert.rejects(queue.enqueue(batch, dir), /前段.*后段/)
    await assert.rejects(batchExport(project, dir, 720, 'current', noop, signal()), /前段.*后段/)
    await queue.enqueue({ ...request, selection }, target)
    await queue.enqueue({ ...batch, batchInputs: [online.id] }, dir)
    assert.equal(queue.protectedMedia().includes(before.path), false)
    const timeout = signal()
    while (queue.list().some((v) => v.status === 'running' || v.status === 'waiting'))
      await delay(20, undefined, { signal: timeout })
    const items = queue.list()
    assert.deepEqual(
      items.map((i) => i.status),
      ['done', 'done'],
      JSON.stringify(items),
    )
    assert.deepEqual(await readdir(items[1].path), ['001-在线.mp4'])
    const direct = await batchExport(project, dir, 720, 'current', noop, signal(), false, undefined, [
      online.id,
    ])
    assert.deepEqual(await readdir(direct), ['001-在线.mp4'])
  } finally {
    await queue.shutdown()
  }
})
