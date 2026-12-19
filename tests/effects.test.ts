import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { blank, checkProject, serialize } from '../src/core/document'
import { effectDraft, parseCube, effects } from '../src/core/effects'
import { parseCommands } from '../src/core/commands'
import { probe, binary, render } from '../src/desktop/media'
import type { Project } from '../src/core/types'
const cube = 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n'
test('registry shares validation with voice, model edits and disabled effects', async () => {
  const asset = await probe('samples/veo_sea.mp4')
  const p: Project = { ...blank(), assets: [asset], sequence: [asset.id, asset.id] }
  const steps = parseCommands('全片加入溶解转场，然后开头2秒加马赛克，然后添加标题卡“Hello”', p, 0)
  assert.deepEqual(
    steps.map((x) => x.effect),
    ['transition', 'mosaic', 'graphic'],
  )
  assert.equal(steps[0].params!.style, 'dissolve')
  assert.equal(steps[1].end, 2)
  assert.equal(steps[2].text, 'Hello')
  for (const id of Object.keys(effects)) {
    const op = effectDraft(id, p, 0, 2)
    op.text = 'test'
    if (id === 'lut') op.params!.cube = parseCube(cube)
    checkProject({ ...p, operations: [op] })
    op.status = 'disabled'
    op.params!.extra = ';movie=/tmp'
    assert.throws(() => checkProject({ ...p, operations: [op] }))
  }
  assert.throws(() => parseCube('LUT_3D_SIZE 2\n0 0 0'))
  assert.throws(() => parseCube(cube + 'file ../source'))
  assert.throws(() => effectDraft('constructor', p, 0, 1))
  assert.equal(JSON.parse(serialize({ ...p, operations: steps })).operations[2].text, 'Hello')
})

test('render the registered processing chains with real video and speech', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-fx-'))
  try {
    const src = join(dir, 'primary.mp4'),
      bg = join(dir, 'green.mp4'),
      song = join(dir, 'song.wav')
    const encode = (args: string[]) => execFileSync(binary('ffmpeg'), ['-loglevel', 'error', ...args])
    encode([
      '-i',
      'samples/ai_talk_en.mp4',
      '-t',
      '2',
      '-vf',
      'scale=320:180',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      src,
    ])
    encode(['-f', 'lavfi', '-i', 'color=0x00ff00:size=320x180:duration=2', bg])
    encode(['-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', song])
    const [a, b, c] = await Promise.all([probe(src), probe(bg), probe(song)])
    const base: Project = { ...blank(), assets: [a, b, c], sequence: [a.id] }
    async function run(ids: string[], wave = false) {
      const p: Project = {
        ...base,
        operations: ids.map((id) => {
          const o = effectDraft(id, base, 0.1, 1.7)
          if (id === 'lut') o.params!.cube = cube
          return o
        }),
      }
      if (ids.includes('duck'))
        p.operations.push({ id: 'song', kind: 'music', assetId: c.id, start: 0, end: 2, status: 'applied' })
      const file = join(dir, ids[0] + '.mp4')
      await render(
        p,
        checkProject(p),
        file,
        { width: 320, height: 180 },
        {},
        () => {},
        new AbortController().signal,
        { wave },
      )
      const result = await probe(file)
      assert.equal(result.duration, 2)
      assert.ok(result.hasAudio)
      return file
    }
    const sample = (path: string) =>
      execFileSync(binary('ffmpeg'), [
        '-loglevel',
        'error',
        '-ss',
        '0.6',
        '-i',
        path,
        '-frames:v',
        '1',
        '-vf',
        'scale=1:1',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ])
    const camera = sample(await run(['camera']))
    assert.ok(camera[1] > 230 && camera[0] < 25 && camera[2] < 25)
    const keyed = sample(await run(['key']))
    assert.ok(keyed[0] > 25 || keyed[2] > 25, 'green screen should reveal underlying image')
    await run(['color', 'lut', 'denoise', 'mosaic', 'blur', 'pip', 'stabilize'])
    await run(['noise', 'eq', 'voice', 'compressor', 'duck', 'loudness'], true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('selecting one shot retains its neighbour throughout an overlapping transition', async () => {
  const a = await probe('samples/veo_sea.mp4')
  const p: Project = { ...blank(), assets: [a], sequence: [a.id, a.id] }
  p.operations = [effectDraft('transition', p, 0, a.duration * 2)]
  for (const clip of checkProject(p).clips) {
    const [cut] = parseCommands('删除这段', p, 0, clip)
    assert.equal(cut.start, clip.sourceStart)
    assert.equal(cut.end, clip.sourceEnd)
    assert.equal(
      checkProject({ ...p, operations: [...p.operations, { ...cut, status: 'applied' }] }).duration,
      a.duration,
    )
  }
})
