import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCommands, correctPlan } from '../src/core/commands'
import { compile } from '../src/core/timeline'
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

test('color grading shares the edit queue with trims',()=>{
  assert.equal(parse('调色')[0].effect,'color')
  assert.deepEqual(parse('剪掉开头 3 秒，然后调色').map(o=>o.kind),['cut','effect'])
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
