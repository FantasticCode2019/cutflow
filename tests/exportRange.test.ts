import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank, checkProject } from '../src/core/document'
import { frameClock, defaultEncoding } from '../src/core/encoding'
import { exportWindow } from '../src/core/exportRange'
import { binary, probe, render } from '../src/desktop/media'

test('selection contains exactly movie timestamps in [in,out) and cannot silently export a different mode', () => {
  for (const label of [24, 25, 29.97, 30, 35, 59.94, 60]) {
    const { fps } = frameClock(label)
    assert.deepEqual(exportWindow(3, label, [5 / fps, 19 / fps]), { fromFrame: 5, toFrame: 19 })
    assert.deepEqual(exportWindow(3, label, [5.1 / fps, 19.1 / fps], 'flat'), { fromFrame: 6, toFrame: 20 })
    assert.throws(() => exportWindow(3, label, [0.01 / fps, 0.98 / fps]), /没有可导出/)
  }
  assert.deepEqual(exportWindow(1.006, 30, [0, 1.006]), { fromFrame: 0, toFrame: 30 })
  for (const range of [[0, 0], [-1, 1], [3, 2], [1, 3.1], [0, Infinity], [NaN, 1], [1], [0, 1, 2]])
    assert.throws(() => exportWindow(3, 30, range as [number, number]))
  assert.throws(() => exportWindow(3, 30, [1, 2], 'batch'))
})

const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-v', 'error', '-nostdin', ...args], { maxBuffer: 10 * 1024 * 1024 })
const pixels = (file: string) =>
  ff('-i', file, '-vf', 'scale=32:18', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
const pcm = (file: string) => ff('-i', file, '-ac', '1', '-ar', '48000', '-f', 's16le', '-')

for (const label of [29.97, 59.94]) {
  test('selection preserves crossfade, caption, speed and audio phase at ' + label + ' fps', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'cutflow-导出选区-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const p = blank()
    for (const [color, hz] of [
      ['red', '440'],
      ['blue', '800'],
    ]) {
      const path = join(dir, color + '.mov')
      ff(
        '-f',
        'lavfi',
        '-i',
        'color=c=' + color + ':s=160x90:r=60:d=2',
        '-f',
        'lavfi',
        '-i',
        'sine=f=' + hz + ':r=48000:d=2',
        '-c:v',
        'libx264',
        '-c:a',
        'pcm_s16le',
        path,
      )
      const a = await probe(path)
      p.assets.push(a)
      p.sequence.push(a.id)
    }
    const music = join(dir, 'loop.wav')
    ff('-f', 'lavfi', '-i', 'sine=f=173:r=48000:d=0.7', music)
    const track = await probe(music)
    p.assets.push(track)
    p.operations = [
      { kind: 'speed', id: 'quick', start: 0, end: 2, value: 2, status: 'applied' },
      {
        kind: 'effect',
        effect: 'transition',
        id: 'join',
        start: 0,
        end: 4,
        params: { style: 'fade', duration: 0.4 },
        status: 'applied',
      },
      { kind: 'caption', id: 'cue', start: 1.2, end: 2.32, text: 'Cue', status: 'applied' },
      { kind: 'music', assetId: track.id, start: 0.1, end: 4, value: 0.37, id: 'music', status: 'applied' },
    ]
    const cue =
      'data:image/png;base64,' +
      ff(
        '-f',
        'lavfi',
        '-i',
        'color=black@0:s=160x90,format=rgba,drawbox=w=60:h=38:color=lime:t=fill:replace=1',
        '-frames:v',
        '1',
        '-c:v',
        'png',
        '-f',
        'image2pipe',
        '-',
      ).toString('base64')
    const timeline = checkProject(p)
    const { fps } = frameClock(label)
    const make = async (name: string, selection?: [number, number]) => {
      const path = join(dir, name + '.mp4')
      await render(
        p,
        timeline,
        path,
        { width: 160, height: 90 },
        { cue },
        () => {},
        AbortSignal.timeout(45000),
        { encoding: { ...defaultEncoding, fps: label }, selection },
      )
      return path
    }
    const movie = await make('all')
    const inFrame = Math.round(0.73 * fps),
      outFrame = Math.round(1.47 * fps)
    const part = await make('part', [inFrame / fps, outFrame / fps])
    const row = 32 * 18 * 3
    const full = pixels(movie),
      slice = pixels(part)
    assert.equal(slice.length, (outFrame - inFrame) * row)
    for (let i = 0; i < slice.length; i += row) {
      let diff = 0
      for (let j = 0; j < row; j++) diff += Math.abs(slice[i + j] - full[inFrame * row + i + j])
      assert(diff / row < 5, 'frame ' + i / row + ' delta ' + diff / row)
    }
    const expected = pcm(movie),
      actual = pcm(part)
    const first = Math.round((inFrame * 48000) / fps),
      after = Math.round((outFrame * 48000) / fps)
    let noise = 0,
      power = 0
    for (let i = 0; i < after - first; i++) {
      const sample = expected.readInt16LE((i + first) * 2)
      power += sample * sample
      noise += (sample - actual.readInt16LE(i * 2)) ** 2
    }
    assert(power > 0 && noise / power < 0.025, 'audio error ratio ' + noise / power)
    assert.equal(pixels(await make('last', [(outFrame - 1) / fps, outFrame / fps])).length, row)
  })
}
