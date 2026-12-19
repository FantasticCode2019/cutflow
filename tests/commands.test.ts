import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCommands, correctPlan } from '../src/core/commands'
import { compile } from '../src/core/timeline'
import { finishingOps } from '../src/core/finishing'
import type { Asset, Project } from '../src/core/types'

const video: Asset = {
  id: 'a',
  name: 'movie.mp4',
  kind: 'video',
  duration: 15,
  path: 'a',
  url: '',
  width: 1280,
  height: 720,
  fps: 24,
  hasAudio: true,
}
const project: Project = {
  version: 1,
  revision: 3,
  name: '剪辑',
  ratio: 'original',
  assets: [video, { ...video, id: 'm', name: '海风.mp3', kind: 'audio' }],
  sequence: ['a', 'a'],
  operations: [],
}
const parse = (s: string, time = 6, p = project) =>
  parseCommands(s, p, time).map(({ id, status, prompt, ...op }) => {
    assert.ok(id)
    assert.equal(status, 'pending')
    assert.equal(prompt, s)
    return op
  })

test('automatic music and replacements leave the detached source alone', () => {
  const p: Project = {
    ...project,
    assets: [...project.assets, { ...project.assets[1], id: 'vox', name: '轻快-原声.flac' }],
    operations: [
      {
        id: 'sep',
        start: 0,
        end: 5,
        kind: 'music',
        status: 'applied',
        detached: true,
        assetId: 'vox',
        value: 1,
      },
    ],
  }
  assert.equal(parse('添加配乐', 0, p)[0].assetId, 'm')
  assert.equal(finishingOps(p, compile(p), 'music', '轻快')[0].assetId, 'm')
  assert.equal(correctPlan('背景音乐换成舒缓的', p)?.changed, false)
  p.operations.push({ id: 'bgm', start: 0, end: 10, kind: 'music', status: 'applied', assetId: 'm' })
  assert.equal(correctPlan('背景音乐换成轻快的', p)?.changed, false)
  p.assets.push({ ...p.assets[1], id: 'calm', name: '舒缓.mp3' })
  assert.deepEqual(
    correctPlan('背景音乐换成舒缓的', p)?.operations.map((o) => o.assetId),
    ['vox', 'calm'],
  )
})

test('voice commands use the playhead or the explicitly selected range', () => {
  assert.deepEqual(parse('这里往前两秒剪掉。'), [{ kind: 'cut', start: 4, end: 6 }])
  assert.deepEqual(parse('删除上一秒'), [{ kind: 'cut', start: 5, end: 6 }])
  assert.deepEqual(parse('从这里往后剪掉三秒', 29), [{ kind: 'cut', start: 29, end: 30 }])
  assert.deepEqual(parse('在这里切一刀'), [{ kind: 'split', start: 6, end: 6 }])
  assert.deepEqual(parse('刚才这段放慢到 0.8 倍速。'), [{ kind: 'speed', start: 0, end: 15, value: 0.8 }])
  assert.deepEqual(parse('从这里开始加入背景音乐。'), [
    { kind: 'music', start: 6, end: 30, assetId: 'm', value: 0.25 },
  ])
  const range = { ...compile(project).clips[1], start: 16, end: 21 }
  const [cut] = parseCommands('把这段删掉', project, 6, range)
  assert.deepEqual([cut.start, cut.end], [16, 21])
})

test('absolute timecodes in a batch all refer to the current preview', () => {
  const ops = parse('删除第 5 秒到第 12 秒的视频，然后把 00:14 到 00:16.5 的画面放大到 1.5 倍，最后两秒静音')
  assert.deepEqual(ops, [
    { kind: 'cut', start: 5, end: 12 },
    { kind: 'zoom', start: 14, end: 16.5, value: 1.5 },
    { kind: 'volume', start: 28, end: 30, value: 0 },
  ])
  assert.equal(project.operations.length, 0)
  assert.deepEqual(parse('剪掉开头和结尾各两秒'), [
    { kind: 'cut', start: 0, end: 2 },
    { kind: 'cut', start: 28, end: 30 },
  ])
  assert.deepEqual(parse('从第3秒开始，加入背景音乐“海风”，音量百分之二十'), [
    { kind: 'music', start: 3, end: 30, assetId: 'm', value: 0.2 },
  ])
  assert.deepEqual(parse('前十秒一点五倍速，后 2 秒音量调到五成'), [
    { kind: 'speed', start: 0, end: 10, value: 1.5 },
    { kind: 'volume', start: 28, end: 30, value: 0.5 },
  ])
})

test('a range ending at an existing cut does not absorb the deleted material', () => {
  const edited: Project = {
    ...project,
    operations: [
      { id: 'old', kind: 'cut', start: 4, end: 10, status: 'applied' },
      { id: 'rate', kind: 'speed', start: 0, end: 4, value: 2, status: 'applied' },
    ],
  }
  assert.deepEqual(parse('前两秒静音，然后从第2秒到第4秒放大到2倍', 0, edited), [
    { kind: 'volume', start: 0, end: 4, value: 0 },
    { kind: 'zoom', start: 10, end: 12, value: 2 },
  ])
})

test('captions preserve literal text and follow an intro trim', () => {
  assert.deepEqual(parse('剪掉开头 3 秒，然后添加字幕“Hello World，然后删除第 2 秒！”', 0), [
    { kind: 'cut', start: 0, end: 3 },
    { kind: 'caption', start: 3, end: 6, text: 'Hello World，然后删除第 2 秒！' },
  ])
  assert.deepEqual(parse('在第 2 秒加字幕「欢迎」，显示 5 秒'), [
    { kind: 'caption', start: 2, end: 7, text: '欢迎' },
  ])
  assert.deepEqual(parse('给这段加字幕：今天天气不错'), [
    { kind: 'caption', start: 0, end: 15, text: '今天天气不错' },
  ])
})

test('color grading shares the edit queue with trims', () => {
  assert.equal(parse('调色')[0].effect, 'color')
  assert.deepEqual(
    parse('剪掉开头 3 秒，然后调色').map((o) => o.kind),
    ['cut', 'effect'],
  )
})

test('unsupported, ambiguous, or destructive requests fail as a whole', () => {
  for (const prompt of [
    '',
    '自动修复人像',
    '删除静音',
    '剪掉开头 3 秒，然后自动修复人像',
    '剪掉前 15 秒，剪掉后 15 秒',
    '剪掉第 5 秒',
    '删除第 5 秒到第 33 秒',
    '放慢到 -0.5 倍速',
    '音量调到120%',
    '不要删掉开头 1 秒',
    '加字幕',
    '在第15秒分割',
    '放大到4倍',
  ])
    assert.throws(() => parse(prompt), Error, prompt)
  assert.throws(() => parse('加背景音乐', 2, { ...project, assets: [video] }), /先导入/)
  assert.throws(() => parse('放慢这段', 2, { ...project, sequence: [] }), /时间线/)
})

test('takeover restores a named pause, changes the music and disables transitions without resuming queued edits', () => {
  const p: Project = {
    ...project,
    assets: [...project.assets, { ...project.assets[1], id: 'b', name: 'sunset_calm.wav' }],
    operations: [
      ...[1, 2, 3].map((i) => ({
        kind: 'cut' as const,
        id: 'c' + i,
        status: 'applied' as const,
        prompt: '删除静音',
        start: i * 3,
        end: i * 3 + 1,
      })),
      { id: 'song', kind: 'music', start: 0, end: 30, status: 'applied', value: 0.18, assetId: 'm' },
      { id: 'fade', kind: 'fade', status: 'pending', start: 4, end: 5 },
      { id: 'last', kind: 'volume', start: 1, end: 2, status: 'pending', value: 0.5 },
    ],
  }
  const changed = correctPlan('停一下，刚才删除的第三段停顿保留，背景音乐换成舒缓的，不需要转场了。', p)!
  assert.ok(changed.changed)
  assert.equal(changed.operations[3].assetId, 'b')
  assert.equal(changed.operations[3].value, 0.18)
  assert.deepEqual(
    changed.operations.map((o) => o.status),
    ['applied', 'applied', 'disabled', 'applied', 'disabled', 'pending'],
  )
  assert.equal(compile({ ...p, operations: changed.operations }).duration, 28)
  assert.equal(compile(p).duration, 27)
  assert.equal(correctPlan('恢复第八段静音，背景音乐换成动感的', p)?.changed, false)
  assert.equal(correctPlan('把这段删掉', p), undefined)
  assert.throws(() => correctPlan('保留第二处停顿，修改所有其他内容', p), /保持不变/)
})

test('effect dimensions, coordinates and signed audio controls survive local parsing', () => {
  const [masked, noise, voice] = parse(
    '开头 3 秒加马赛克，宽度百分之四十，高度 20%，水平位置 0%，垂直位置100%，像素块 32，然后全片音频降噪十八分贝，然后人声增强增益 -3 dB',
  )
  assert.equal(masked.effect, 'mosaic')
  assert.deepEqual([masked.start, masked.end], [0, 3])
  assert.deepEqual(masked.params, { x: 0, y: 100, width: 40, height: 20, block: 32 })
  assert.deepEqual(noise.params, { reduction: 18 })
  assert.deepEqual([noise.start, noise.end], [0, 30])
  assert.deepEqual(voice.params, { gain: -3 })
  assert.deepEqual(parse('右上角局部模糊，宽45%，高30%，强度20')[0].params, {
    x: 100,
    y: 0,
    width: 45,
    height: 30,
    sigma: 20,
  })
  assert.deepEqual(parse('基础调色，亮度 -0.15，对比度 1.5，饱和度 1.25')[0].params, {
    brightness: -0.15,
    contrast: 1.5,
    saturation: 1.25,
  })
})

test('transition durations do not replace the output range or consume the playhead', () => {
  for (const s of [
    '全片加溶解转场，时长 0.8 秒',
    '加 0.8 秒的溶解转场',
    '溶解转场800毫秒',
    '使用零点八秒溶解转场',
    '全片添加溶解转场持续0.8秒',
  ]) {
    const [item] = parse(s, 8)
    assert.deepEqual(item.params, { style: 'dissolve', duration: 0.8 }, s)
    assert.deepEqual([item.start, item.end], [0, 30], s)
  }
  const [range] = parse('第10秒到第18秒加入向左擦除转场，时长0.5秒')
  assert.deepEqual([range.start, range.end], [10, 18])
  assert.deepEqual(range.params, { style: 'wipeleft', duration: 0.5 })
})

test('invalid or unrecognized numeric effect parameters never fall back to defaults', () => {
  for (const s of [
    '马赛克宽度120%',
    '马赛克宽度0%',
    '马赛克宽度三十像素',
    '马赛克面积40%',
    '马赛克宽度20%宽度40%',
    '马赛克宽度-20%',
    '溶解转场时长8秒',
    '全片音频降噪38dB',
    '马赛克宽度很小',
    '剪掉前2秒，然后视频降噪强度18',
  ]) {
    assert.throws(() => parse(s), Error, s)
  }
})

test('takeover uses the most recent silence batch even before an older pending tail', () => {
  const gap = (
    batchId: string,
    slot: number,
    start: number,
    status: 'applied' | 'pending' | 'disabled' = 'applied',
  ) => ({
    kind: 'cut' as const,
    prompt: '删除静音',
    id: batchId + slot,
    batchId,
    start,
    end: start + 0.4,
    status,
  })
  const p = {
    ...project,
    operations: [
      gap('old', 1, 1),
      gap('old', 2, 2),
      gap('old', 3, 3),
      gap('new', 1, 5),
      gap('new', 2, 6, 'disabled'),
      gap('new', 3, 7),
      gap('old', 4, 8, 'pending'),
    ],
  }
  const change = correctPlan('停一下，刚才删除的第三段停顿保留', p)!
  assert.deepEqual(
    change.operations.map((o) => o.status),
    ['applied', 'applied', 'applied', 'applied', 'disabled', 'disabled', 'pending'],
  )
  assert.equal(p.operations[5].status, 'applied')
  const updated = { ...p, operations: change.operations }
  assert.equal(correctPlan('保留刚才第三段停顿', updated)?.changed, false)
  assert.equal(correctPlan('恢复第四处静音', updated)?.changed, false)
  const next = correctPlan('恢复第一段停顿', updated)!
  assert.equal(next.operations[3].status, 'disabled')
  assert.equal(next.operations[0].status, 'applied')
})

test('legacy silence numbering follows the most recent contiguous source-ordered pass', () => {
  const old = Array.from({ length: 6 }, (_, i) => ({
    kind: 'cut' as const,
    prompt: '删除静音',
    id: 's' + i,
    start: (i % 3) * 2 + 1,
    end: (i % 3) * 2 + 1.3,
    status: 'applied' as const,
  }))
  const result = correctPlan('刚才第三段停顿保留', { ...project, operations: old })!
  assert.equal(result.operations[5].status, 'disabled')
  assert.equal(result.operations[2].status, 'applied')
  const split = { kind: 'split' as const, id: 'split', start: 8, end: 8, status: 'applied' as const }
  const last = { ...old[0], id: 'last', start: 9, end: 9.2 }
  assert.equal(
    correctPlan('恢复第二个停顿', { ...project, operations: [...old, split, last] })?.changed,
    false,
  )
})

test('output-time cuts reject changed crossfades while explicit whole shots retain their source anchors', () => {
  const p: Project = {
    ...project,
    assets: [{ ...video, duration: 3 }],
    operations: [
      {
        id: 'xf',
        kind: 'effect',
        effect: 'transition',
        params: { style: 'fade', duration: 0.4 },
        status: 'applied',
        start: 0,
        end: 6,
      },
    ],
  }
  const t = compile(p)
  assert.equal(t.duration, 5.6)
  assert.throws(() => parse('删除第2.75秒到第2.85秒', 0, p), /交叠转场/)
  assert.throws(() => parse('删除开头1秒，然后删除第2.75秒到第2.85秒', 0, p), /交叠转场/)
  assert.deepEqual(parse('删除开头1秒', 0, p), [{ kind: 'cut', start: 0, end: 1 }])
  const [shot] = parseCommands('删掉这段', p, 0, t.clips[1])
  assert.deepEqual([shot.start, shot.end], [3, 6])
  assert.throws(() => parseCommands('删掉这段', p, 0, { ...t.clips[0], start: 2.75, end: 2.85 }), /交叠转场/)
})
