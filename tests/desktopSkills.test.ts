import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { blank, maxAssets } from '../src/core/document'
import { skillCommand, skillDefinition, skillInputs, skills } from '../src/core/skills/catalog'
import { canReplace, placeResult } from '../src/core/skills/placement'
import { validateSkill } from '../src/core/skills/schema'
import { compile } from '../src/core/timeline'
import type { Asset, Project } from '../src/core/types'
import { checkReply, checkRequest } from '../src/desktop/ipc/validation'
import { probe } from '../src/desktop/media/assets'
import { mediaFingerprint } from '../src/desktop/projectMedia'
import { executeSkill } from '../src/desktop/skills/execute'

const source: Asset = {
  id: 'a',
  path: 'a.mp4',
  name: 'a',
  kind: 'video',
  duration: 8,
  width: 160,
  height: 90,
  fps: 30,
  hasAudio: true,
  url: '',
}
const derived: Asset = { ...source, id: 'b', path: 'b.mp4', name: 'b', duration: 9 }
const single: Project = { ...blank(), assets: [source], sequence: ['a'] }

test('skill commands resolve names and bounded presets without accepting command lines or paths', () => {
  for (const [id, def] of Object.entries(skills)) {
    assert.equal(skillCommand('FFmpeg ' + id.toUpperCase())?.tool, id)
    assert.equal(skillCommand('打开' + def.title)?.tool, id)
  }
  assert.deepEqual(skillCommand('请帮我定格 1.5 秒。'), { tool: 'freeze', params: { hold: 1.5 } })
  assert.deepEqual(skillCommand('片尾补黑'), { tool: 'pad', params: { start: 0, end: 1 } })
  assert.throws(() => skillCommand('定格 601 秒'), /定格时长/)
  for (const name of [
    '__proto__',
    'constructor',
    'toString',
    'ffmpeg -i a.mp4',
    'crop /tmp/file',
    'verify; x',
  ]) {
    assert.equal(skillCommand(name), undefined)
    assert.throws(() => skillDefinition(name), /未注册/)
  }
})

test('skill schemas enforce typed values, ranges, steps, choices and text limits', () => {
  assert.equal(validateSkill(skills.freeze, { hold: 0.001 }).mode, 'insert')
  for (const input of [
    null,
    [],
    new Date(),
    Object.create({ hold: 2 }),
    JSON.parse('{"__proto__":{}}'),
    { output: 'b.mp4' },
    { filter: 'crop' },
  ])
    assert.throws(() => validateSkill(skills.freeze, input), /无法识别/)
  for (const hold of [NaN, Infinity, '1', 0, 0.0005, 1.0001, 601])
    assert.throws(() => validateSkill(skills.freeze, { hold }), /定格时长/)
  for (const mode of ['constructor', 'full -i video', '__proto__', true])
    assert.throws(() => validateSkill(skills.verify, { mode }), /检查范围/)
  assert.throws(() => validateSkill(skills.crop, { width: 101 }), /裁切宽度/)
  assert.throws(() => validateSkill(skills.pad, { color: '#FFFFFF,scale=1' }), /颜色/)
  for (const title of ['a\nb', 'a\0b', 'x'.repeat(201)])
    assert.throws(() => validateSkill(skills.metadata, { title }), /标题/)
  assert.equal(validateSkill(skills.metadata, { chapters: '0 甲\n1 乙' }).chapters, '0 甲\n1 乙')
})

test('skill IPC rejects malformed IDs, oversized payloads and malformed results', () => {
  const request = { tool: 'crop', ids: ['a'], params: { width: 120 }, previewAt: 1 }
  checkRequest('runSkill', [request, 1])
  for (const patch of [
    { ids: new Array(1) },
    { ids: Array(maxAssets + 1).fill('a') },
    { ids: [source] },
    { previewAt: NaN },
    { params: { width: Infinity } },
    { params: { nested: {} } },
    { params: { title: 'a'.repeat(16001) } },
    { params: Object.fromEntries(Array.from({ length: 41 }, (_, i) => [i, i])) },
  ])
    assert.throws(() => checkRequest('runSkill', [{ ...request, ...patch }, 1]), /请求参数/)
  checkReply('runSkill', null)
  checkReply('runSkill', { message: '完成', asset: derived, file: derived.path })
  assert.throws(() =>
    checkReply('runSkill', { message: '完成', rect: { x: -1, y: 1, width: 32, height: 16 } }),
  )
})

test('input policies distinguish video, audio, image sequences, generated media and grids', () => {
  const still: Asset = { ...source, id: 'still', still: true, hasAudio: false }
  const audio: Asset = { ...source, id: 'music', kind: 'audio' }
  skillInputs('background', [])
  skillInputs('grid', [source, still])
  skillInputs('sequence', [])
  skillInputs('sequence', [still])
  for (const tool of ['probe', 'loudness']) skillInputs(tool, [audio])
  for (const tool of ['crop', 'freeze', 'verify']) {
    assert.throws(() => skillInputs(tool, [audio]), /类型/)
    assert.throws(() => skillInputs(tool, [still]), /类型/)
  }
  assert.throws(() => skillInputs('sequence', [source]), /类型/)
  assert.throws(() => skillInputs('background', [source]), /数量/)
  assert.throws(() => skillInputs('grid', [source]), /数量/)
  assert.throws(() => skillInputs('grid', Array(10).fill(source)), /数量/)
})

test('replacement is offered only for a matching source and a compatible timeline', () => {
  const [clip] = compile(single).clips
  assert(!canReplace(single, undefined, ['a'], 'crop'))
  assert(!canReplace(single, clip, ['b'], 'crop'))
  assert(!canReplace(single, clip, ['a', 'b'], 'crop'))
  for (const tool of ['cut', 'sequence', 'grid', 'background', 'look', 'proxy'])
    assert(!canReplace(single, clip, ['a'], tool))
  const cue = { id: 'cue', start: 1, end: 2, text: '原文' }
  for (const tool of ['freeze', 'reverse', 'loop', 'pad']) {
    assert(canReplace(single, clip, ['a'], tool))
    assert(!canReplace({ ...single, transcript: [cue] }, clip, ['a'], tool))
    assert(!canReplace({ ...single, ranges: [{ in: 2, out: 4 }] }, clip, ['a'], tool))
    assert(
      !canReplace(
        { ...single, operations: [{ ...cue, kind: 'caption', status: 'applied' }] },
        clip,
        ['a'],
        tool,
      ),
    )
  }
  const swapped = { ...single, ...placeResult(single, derived, 'replace', clip) }
  const timeline = compile(swapped)
  assert.equal(timeline.duration, derived.duration)
  assert(!canReplace(swapped, timeline.clips[0], ['a'], 'crop'))
})

test('library, append and replacement preserve original files and repeated source ranges', () => {
  const p: Project = {
    ...single,
    sequence: ['a', 'a'],
    ranges: [
      { in: 4, out: 7 },
      { in: 1, out: 5 },
    ],
    operations: [{ id: 'cut', kind: 'cut', start: 2, end: 4, status: 'applied' }],
  }
  const original = structuredClone(p)
  const clip = compile(p).clips.at(-1)!
  assert(canReplace(p, clip, ['a'], 'crop'))
  assert.deepEqual(placeResult(p, derived, 'library'), { assets: [source, derived] })
  const appended = placeResult(p, derived, 'append')
  assert.deepEqual(appended.sequence, ['a', 'a', 'b'])
  assert.deepEqual(appended.ranges, [...p.ranges!, { in: 0, out: 9 }])
  const swapped = { ...p, ...placeResult(p, derived, 'replace', clip) }
  assert.deepEqual(swapped.assets, [source, derived])
  assert.deepEqual(swapped.sequence, ['a', 'b'])
  assert.deepEqual(swapped.ranges, p.ranges)
  assert.deepEqual(
    compile(swapped).clips.map((c) => [c.assetId, c.in, c.out]),
    [
      ['a', 4, 6],
      ['b', 2, 5],
    ],
  )
  assert.throws(() => placeResult(p, { ...derived, duration: 4 }, 'replace', clip), /过短/)
  assert.throws(() => placeResult(p, derived, 'replace', { ...clip, assetId: 'missing' }), /找不到/)
  assert.deepEqual(p, original)
})

test('skill execution checks fingerprints, cleans failed jobs and publishes distinct verified files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-技能 保存-'))
  const signal = AbortSignal.timeout(30000)
  try {
    const background = {
      tool: 'background',
      inputs: [],
      params: { width: 160, height: 90, duration: 0.5 },
      signal,
    }
    await assert.rejects(executeSkill(background), /保存位置/)
    await assert.rejects(executeSkill({ ...background, signal: AbortSignal.abort() }, dir), {
      name: 'AbortError',
    })
    assert.deepEqual(await readdir(dir), [])
    const { file } = await executeSkill(background, dir)
    assert(file)
    const input = await probe(file, signal)
    const original = await readFile(file)
    const fingerprint = await mediaFingerprint(file)
    const job = {
      tool: 'crop',
      inputs: [{ ...input, fingerprint }],
      params: { width: 120, height: 60 },
      signal,
    }
    for (const invalid of [undefined, 'incorrect'])
      await assert.rejects(
        executeSkill({ ...job, inputs: [{ ...input, fingerprint: invalid }] }, dir),
        /原片已变更/,
      )
    await assert.rejects(executeSkill({ ...job, params: { ...job.params, x: 100 } }, dir), /超出原片/)
    await assert.rejects(executeSkill({ ...job, tool: 'probe', params: {} }, dir, 0), /预览/)
    const analysis = await executeSkill({ ...job, tool: 'probe', params: {} })
    assert(!analysis.file)
    assert.deepEqual(await readdir(dir), [basename(file)])
    const outputs = [file]
    for (let i = 0; i < 2; i++) {
      const { file: output } = await executeSkill(job, dir)
      assert(output && !outputs.includes(output))
      assert.equal(dirname(output), dir)
      const result = await probe(output, signal)
      assert.deepEqual([result.width, result.height], [120, 60])
      outputs.push(output)
    }
    assert.deepEqual((await readdir(dir)).sort(), outputs.map((p) => basename(p)).sort())
    assert.deepEqual(await readFile(file), original)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
