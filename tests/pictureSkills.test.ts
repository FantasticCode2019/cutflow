import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pictureSkills, previewTools } from '../src/core/skills/picture'
import { validateSkill, type SkillParams } from '../src/core/skills/schema'
import { runPicture, previewPicture } from '../src/desktop/skills/picture'
import { probe } from '../src/desktop/media/assets'
import { input, run } from '../src/desktop/media/runtime'

test('frame tools detect real borders, decode each output and preserve video clocks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-画幅-'))
  const signal = AbortSignal.timeout(90000)
  try {
    const source = join(dir, '源 视频.mp4')
    await run(
      'ffmpeg',
      [
        '-f',
        'lavfi',
        '-i',
        'color=white:s=128x72:r=25:d=1',
        '-f',
        'lavfi',
        '-i',
        'sine=d=1',
        '-vf',
        'pad=160:96:16:12',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        source,
      ],
      { signal },
    )
    const asset = await probe(source, signal)
    const invoke = async (tool: string, options: SkillParams = {}) => {
      const output = join(dir, tool + (options.mode ?? '') + (tool === 'look' ? '.png' : '.mp4'))
      const params = validateSkill(pictureSkills[tool], options)
      const result = await runPicture({ tool, inputs: [asset], output, params, signal })
      if (tool === 'cropdetect') return result
      await run('ffmpeg', ['-v', 'error', '-xerror', ...input(output), '-f', 'null', '-'], { signal })
      return probe(output, signal)
    }
    await assert.rejects(invoke('cut', { start: 0.5, end: 0.2 }), /起点/)
    await assert.rejects(invoke('cut', { end: 2 }), /时长/)
    for (const mode of ['accurate', 'copy']) {
      const clipped = await invoke('cut', { start: 0.2, end: 0.8, mode })
      assert('duration' in clipped && clipped.hasAudio)
      if (mode === 'accurate') assert(Math.abs(clipped.duration - 0.6) < 0.05)
    }
    const detection = await invoke('cropdetect')
    assert('rect' in detection)
    assert.deepEqual(detection.rect, { x: 16, y: 12, width: 128, height: 72 })
    await assert.rejects(invoke('crop', { x: 40, width: 128, height: 72 }), /超出/)
    const cases: [string, SkillParams, number, number][] = [
      ['crop', detection.rect!, 128, 72],
      ['sphere', { width: 128, height: 72 }, 128, 72],
      ['straighten', {}, 160, 96],
      ['deinterlace', {}, 160, 96],
      ['deinterlace', { mode: 'send_field' }, 160, 96],
      ['proxy', { width: 80 }, 80, 48],
      ['loop', { times: 2 }, 160, 96],
      ['look', { rows: 2, cols: 3, width: 100, height: 60 }, 300, 120],
      ...['cover', 'blur', 'contain'].map((mode): [string, SkillParams, number, number] => [
        'fit',
        { mode, width: 90, height: 160 },
        90,
        160,
      ]),
    ]
    for (const [tool, params, w, h] of cases) {
      if (previewTools.has(tool)) {
        const before = await readdir(dir)
        const frame = await previewPicture(
          { tool, params: validateSkill(pictureSkills[tool], params), inputs: [asset], output: '', signal },
          0.3,
        )
        assert.match(frame.frame!, /^data:image\/jpeg;base64,\/9j/)
        assert.deepEqual(await readdir(dir), before)
      }
      const out = await invoke(tool, params)
      assert('width' in out)
      assert.deepEqual([out.width, out.height], [w, h], tool)
      if (tool !== 'look') {
        assert(out.hasAudio, tool)
        assert(Math.abs(out.duration - (tool === 'loop' ? 2 : 1)) < 0.1, tool + ' ' + out.duration)
        if (params.mode === 'send_field') assert.equal(out.fps, 50)
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('sequence takes explicit files, sorts numbers naturally and keeps manual order on request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-%序列-'))
  const signal = AbortSignal.timeout(30000)
  try {
    const inputs = []
    for (const [name, color] of [
      ['10', 'blue'],
      ['2', 'red'],
      ['3', 'green'],
    ]) {
      const file = join(dir, '图 ' + name + '.png')
      await run(
        'ffmpeg',
        ['-f', 'lavfi', '-i', 'color=' + color + ':s=96x64', '-frames:v', '1', '-update', '1', file],
        { signal },
      )
      if (name !== '3') inputs.push(await probe(file, signal))
    }
    for (const order of ['name', 'manual']) {
      const output = join(dir, order + '.mp4')
      await runPicture({
        tool: 'sequence',
        inputs,
        output,
        params: validateSkill(pictureSkills.sequence, { fps: 2, order }),
        signal,
      })
      const out = await probe(output, signal)
      assert.equal(out.duration, 1)
      const rgb = await run(
        'ffmpeg',
        [...input(output), '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
        { signal },
      )
      assert.equal(rgb.length, 6)
      assert.equal(rgb[0] > rgb[2], order === 'name')
      assert.equal(rgb[3] > rgb[5], order === 'manual')
    }
    assert(!(await readdir(dir)).some((n) => n.startsWith('frames-')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
