import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { motionSkills } from '../src/core/skills/motion'
import { validateSkill, type SkillParams } from '../src/core/skills/schema'
import type { Asset } from '../src/core/types'
import { probe } from '../src/desktop/media/assets'
import { input, run } from '../src/desktop/media/runtime'
import { runMotion } from '../src/desktop/skills/motion'

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow 动作-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const signal = AbortSignal.timeout(60000)
  const ff = (...args: string[]) => run('ffmpeg', ['-xerror', ...args], { signal })
  let i = 0
  async function render(tool: string, inputs: Asset[], values: SkillParams = {}) {
    const params = validateSkill(motionSkills[tool], values)
    const output = join(dir, tool + i++ + '.mp4')
    await runMotion({ tool, inputs, params, output, signal })
    return probe(output, signal)
  }
  async function bars(duration = 2) {
    const file = join(dir, '原片-' + duration + '.mp4')
    await ff(
      '-f',
      'lavfi',
      '-i',
      `nullsrc=s=96x64:r=10:d=${duration},geq=lum=30+N*2:cb=128:cr=128`,
      '-f',
      'lavfi',
      '-i',
      `sine=f=440:r=48000:d=${duration}`,
      '-af',
      "volume=0:enable='gt(t,0.9)'",
      '-c:v',
      'libx264',
      '-g',
      '10',
      '-c:a',
      'aac',
      file,
    )
    return probe(file, signal)
  }
  const luma = async (asset: Asset) => {
    const result = await ff(
      ...input(asset.path),
      '-an',
      '-vf',
      'scale=1:1',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-',
    )
    return Array.from(result)
  }
  async function volume(asset: Asset) {
    const buf = await ff(...input(asset.path), '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
    return (s: number) => {
      const start = Math.floor(8000 * s)
      let peak = 0
      for (let i = start; i < start + 400; i++) peak = Math.max(peak, Math.abs(buf.readInt16LE(i * 2)))
      return peak
    }
  }
  return { dir, signal, render, ff, bars, luma, volume }
}

test('freeze inserts the selected picture and matched silence at the start, inside and at the end', async (t) => {
  const { bars, render, luma, volume } = await setup(t)
  const original = await bars()
  const before = await luma(original)
  for (const at of [0, 0.5, 2]) {
    const out = await render('freeze', [original], { at, hold: 0.5 })
    assert.equal(out.duration, 2.5)
    const after = await luma(out)
    assert.equal(after.length, 25)
    const j = at * 10
    for (let i = 0; i < 25; i++) {
      const index = i < j ? i : i >= j + 5 ? i - 5 : Math.min(19, j)
      assert(Math.abs(after[i] - before[index]) <= 3, JSON.stringify({ at, i, index, before, after }))
    }
    const peak = await volume(out)
    assert(peak(at + 0.1) < 80)
    assert(peak(at === 0 ? 0.6 : 0.1) > 1000)
    if (at === 0.5) assert(peak(1.15) > 1000)
  }
  await assert.rejects(render('freeze', [original], { at: 3 }), /超过/)
})

test('padding adds solid frames and silence without cutting the video or original audio', async (t) => {
  const { bars, render, luma, volume } = await setup(t)
  const original = await bars()
  const padded = await render('pad', [original], { start: 0.2, end: 0.4 })
  assert.equal(padded.duration, 2.6)
  const pixels = await luma(padded)
  assert.equal(pixels.length, 26)
  assert(pixels[1] < 5 && pixels[2] > 10 && pixels[21] > 40 && pixels[22] < 5)
  const peak = await volume(padded)
  assert(peak(0.1) < 80 && peak(0.25) > 1000 && peak(2.35) < 80)
  await assert.rejects(render('pad', [original], { start: 0, end: 0 }), /至少/)
})

test('reverse preserves the first, last and all interior frames across bounded chunks with one audio clock', async (t) => {
  const { dir, bars, luma, volume, render } = await setup(t)
  const original = await bars(11.3)
  const before = await luma(original)
  const out = await render('reverse', [original])
  const reversed = await luma(out)
  assert.equal(out.duration, 11.3)
  assert.equal(reversed.length, before.length)
  for (const [i, value] of before.reverse().entries())
    assert(Math.abs(value - reversed[i]) < 4, JSON.stringify({ i, value, reversed }))
  const peak = await volume(out)
  assert(peak(0.1) < 80 && peak(10.2) < 80 && peak(10.8) > 1000)
  assert(!(await readdir(dir)).some((name) => name.startsWith('reverse-')))
  const silent = await render('reverse', [await bars()], { audio: 'mute' })
  assert(!silent.hasAudio)
  await assert.rejects(render('reverse', [{ ...original, duration: 121 }]), /120/)
})

test('solid and angled gradient backgrounds stay fixed and do not require an input', async (t) => {
  const { render, ff } = await setup(t)
  const values = { width: 96, height: 64, duration: 1, color: '#ff0000', color2: '#0000ff', fps: 29.97 }
  for (const mode of ['solid', 'gradient']) {
    const asset = await render('background', [], { ...values, mode, angle: 180 })
    assert.deepEqual([asset.hasAudio, asset.width, asset.height], [false, 96, 64])
    assert(Math.abs(asset.fps - 30000 / 1001) < 1e-6)
    const pixels = await ff(
      ...input(asset.path),
      '-vf',
      'scale=8:1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    )
    assert.equal(pixels.length, 30 * 8 * 3)
    for (const frame of [0, 29]) {
      const i = frame * 24
      assert(pixels[i + 21] > 190)
      assert(mode === 'gradient' ? pixels[i + 2] > 190 : pixels[i] > 190)
    }
  }
  await assert.rejects(render('background', [], { width: 4096, height: 4096 }), /像素/)
  await assert.rejects(render('background', [], { color: 'red,negate' }), /参数/)
})

test('grid follows cell order, gap, image persistence and the selected audio track', async (t) => {
  const { dir, signal, render, ff, bars, volume } = await setup(t)
  const original = await bars()
  const right = await render('background', [], { width: 96, height: 64, duration: 3, color: '#0000ff' })
  const png = join(dir, '左边.png')
  await ff('-f', 'lavfi', '-i', 'color=red:s=96x64', '-frames:v', '1', '-update', '1', png)
  const still = await probe(png, signal)
  const cell = { cellWidth: 96, cellHeight: 64, gap: 8 }
  const longest = await render('grid', [still, original, right], {
    ...cell,
    cols: 3,
    audioFrom: 2,
    duration: 'longest',
  })
  assert.deepEqual([longest.width, longest.height, longest.duration, longest.hasAudio], [304, 64, 3, true])
  const image = await ff(
    '-ss',
    '2.5',
    ...input(longest.path),
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  )
  const row = 32 * 304 * 3
  assert(image[row + 30] > 200 && image[row + 300] < 5 && image[row + 420] > 40 && image[row + 810 + 2] > 200)
  const peak = await volume(longest)
  assert(peak(0.1) > 1000 && peak(2.5) < 80)
  const shortest = await render('grid', [original, right], cell)
  assert.equal(shortest.duration, 2)
  assert(!shortest.hasAudio)
  await assert.rejects(render('grid', [original, right], { cols: 3 }), /需选择/)
  await assert.rejects(render('grid', [original, right], { audioFrom: 2 }), /原声/)
  await assert.rejects(render('grid', [still, still]), /至少需要一个视频/)
  await assert.rejects(render('grid', [original, right], { cellWidth: 4096 }), /宽高/)
})
test('VFR reversal across a long gap keeps the held frame and mirrors a short audio track', async (t) => {
  const { dir, signal, render, ff, luma, volume } = await setup(t)
  const path = join(dir, '录屏.mp4')
  await ff(
    '-f',
    'lavfi',
    '-i',
    "nullsrc=s=96x64:r=30000/1001:d=12.8,geq=lum='30+180*gte(T,8)':cb=128:cr=128",
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:r=48000:d=1',
    '-vf',
    "select='lt(t,2)+gt(t,8)'",
    '-fps_mode',
    'vfr',
    '-c:v',
    'libx264',
    '-g',
    '15',
    '-c:a',
    'aac',
    path,
  )
  const original = await probe(path, signal)
  const out = await render('reverse', [original])
  const reversed = await luma(out)
  const frame = (s: number) => reversed[Math.round(out.fps * s)]
  // The five-second reversal block starts inside a six-second gap. A
  // blind keyframe seek can display the final shot for too long.
  assert(frame(4.6) > 190 && frame(4.9) < 45)
  assert(Math.abs(original.duration - out.duration) < 1 / out.fps)
  const peak = await volume(out)
  assert(peak(0.1) < 80 && peak(11.6) < 80 && peak(12.1) > 1000)
})
