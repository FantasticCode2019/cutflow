import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaults } from '../src/core/effects'
import { followUp } from '../src/core/followUp'
import { compile } from '../src/core/timeline'
import type { Asset, Operation, Project } from '../src/core/types'

const video: Asset = {
  id: 'a',
  path: 'test.mp4',
  name: 'test.mp4',
  url: '',
  duration: 10,
  kind: 'video',
  fps: 30,
  width: 640,
  height: 360,
  hasAudio: true,
}
const project = (...operations: Operation[]): Project => ({
  version: 1,
  name: 'test',
  ratio: 'original',
  revision: 0,
  sequence: ['a', 'a'],
  assets: [video, { ...video, id: 'bgm', kind: 'audio' }],
  operations,
})
const volume: Operation = { id: 'v', start: 0, end: 10, kind: 'volume', value: 0.8, status: 'applied' }
const music: Operation = {
  id: 'm',
  start: 0,
  end: 10,
  kind: 'music',
  assetId: 'bgm',
  status: 'pending',
  mediaOffset: 0.5,
  autoPlan: { id: 'rough', kind: 'music' },
}
const caption: Operation = {
  id: 'c',
  start: 2,
  end: 5,
  kind: 'caption',
  text: '原文',
  status: 'applied',
  cueId: 'cue',
  emphasis: true,
}
const effect = (id: string): Operation => ({
  id,
  kind: 'effect',
  start: 0,
  end: 20,
  status: 'applied',
  effect: id,
  params: defaults(id),
})
function change(prompt: string, target: Operation) {
  const result = followUp(prompt, project(target), [target.id])
  assert.ok(result?.message, prompt)
  assert.deepEqual(result.ids, [target.id])
  return result.operations[0]
}

test('retargets a unique property within a turn and keeps unrelated steps and the paused queue intact', () => {
  const other = { ...volume, id: 'elsewhere' }
  const p = project(music, volume, other)
  const before = structuredClone(p)
  const update = followUp('请把刚才的配乐音量改成百分之三十！', p, ['v', 'm'])!
  assert.deepEqual(update.ids, ['m'])
  assert.match(update.message, /配乐音量.*30%/)
  const { autoPlan, ...manual } = music
  assert.deepEqual(update.operations[0], { ...manual, value: 0.3 })
  assert.equal(update.operations[1], volume)
  assert.equal(update.operations[2], other)
  assert.deepEqual(p, before)
  const next = followUp('再小一点', { ...p, operations: update.operations }, update.ids)!
  assert.equal(next.operations[0].value, 0.2)
  assert.equal(next.operations[0].status, 'pending')
  assert.equal(change('再小一点', music).value, 0.15)
  assert.equal(change('改成 ５０％', volume).value, 0.5)
  assert.equal(change('把刚才的音量改成 30%', volume).value, 0.3)
  assert.equal(change('改为七成', volume).value, 0.7)
  assert.equal(change('再小一点', { ...music, detached: true, autoPlan: undefined }).value, 0.9)
})

test('speed, framing, and gradual zoom use the target units and retain disabled state', () => {
  const speed: Operation = { ...volume, kind: 'speed', value: 1, status: 'disabled' }
  const zoom: Operation = { ...volume, kind: 'zoom', value: 1.4 }
  assert.deepEqual(change('改成 1.5 倍速', speed), { ...speed, value: 1.5 })
  assert.equal(change('把它改为一点五倍速', speed).value, 1.5)
  assert.equal(change('再快一点', speed).value, 1.1)
  assert.equal(change('再慢一点', speed).value, 0.9)
  assert.equal(change('再小一点', zoom).value, 1.3)
  assert.equal(change('缩放改成 150%', zoom).value, 1.5)
  assert.equal(change('改成 1.15 倍', { ...zoom, kind: 'motion' }).value, 1.15)
  assert.throws(() => change('改成 1.5 倍速', zoom))
  assert.throws(() => change('再快一点', volume))
  assert.throws(() => change('改成 5 倍', speed), /倍速/)
  assert.throws(() => change('改成 125%', volume), /音量/)
  assert.throws(() => change('再小一点', { ...volume, value: 0 }), /音量/)
  assert.throws(() => change('改成 ２ 倍', { ...zoom, kind: 'motion' }), /推近/)
})

test('protects quoted text and cue links for captions and animated subtitles', () => {
  const text = 'Hello World，再小一点，然后删除开头两秒！'
  assert.deepEqual(change('字幕改成“' + text + '”', caption), { ...caption, text })
  const animated = { ...effect('subtitle'), text: '旧' }
  assert.deepEqual(change('把刚才的字幕改为「CutFlow 2.0」', animated), { ...animated, text: 'CutFlow 2.0' })
  assert.throws(() => change('字幕内容改成 2 秒', caption), /引号/)
  assert.throws(() => change('动画字幕时长改成 2 秒', caption), /匹配/)
  for (const bad of ['字幕改成“ ”', '字幕改成“甲”“乙”', '字幕改成今天不错', '字幕改成“甲”再加一首歌'])
    assert.throws(() => change(bad, caption), /引号/)
})

test('duration edits use the output clock and preserve transition style and source scope', () => {
  const speed: Operation = { ...volume, kind: 'speed', value: 2 }
  const cut: Operation = { id: 'cut', kind: 'cut', status: 'applied', start: 3, end: 4 }
  const p = project(speed, cut, caption)
  const result = followUp('改成两秒', p, ['c'])!
  assert.deepEqual(result.operations[2], { ...caption, end: 7 })
  const visible = compile({ ...p, operations: result.operations }).captions[0]
  assert.equal(visible.end - visible.start, 2)
  assert.throws(() => change('改成 20 秒', caption), /范围/)
  const transition = effect('transition')
  assert.deepEqual(change('改成 2 秒', transition), {
    ...transition,
    params: { ...transition.params, duration: 2 },
  })
  assert.equal(change('把刚才的转场时长改成五百毫秒', transition).params?.duration, 0.5)
  assert.equal(change('再短一点', transition).params?.duration, 0.3)
  assert.throws(() => change('改成 3.5 秒', transition), /转场时长/)
  assert.throws(() => change('改成 2 秒', { ...transition, end: 5 }), /切点/)
  const fade: Operation = { kind: 'fade', start: 3, end: 4, id: 'fade', status: 'applied' }
  assert.deepEqual(change('改成半秒', fade), { ...fade, end: 3.5 })
})

test('changes only a specified effect field, reusing registry ranges and units', () => {
  const mask = effect('mosaic')
  assert.deepEqual(change('马赛克宽度改成 40%', mask), { ...mask, params: { ...mask.params, width: 40 } })
  assert.equal(mask.params?.width, 25)
  assert.equal(change('把刚才的像素块改为 16 像素', mask).params?.block, 16)
  assert.equal(change('改成 15 分贝', effect('noise')).params?.reduction, 15)
  assert.equal(change('改成负三分贝', effect('voice')).params?.gain, -3)
  assert.throws(() => change('改成 50%', mask), /不支持/)
  assert.throws(() => change('宽度改成 150%', mask), /宽度/)
  assert.throws(() => change('宽度改成 3 秒', mask), /单位/)
})

test('cancel and restore form one atomic change without reviving previously disabled operations', () => {
  const off: Operation = { ...volume, id: 'off', status: 'disabled' }
  const p = project(volume, off, caption, music)
  const cancel = followUp('取消刚才的操作', p, ['m', 'v', 'off'])!
  assert.deepEqual(cancel.ids, ['m', 'v'])
  assert.deepEqual(
    cancel.operations.map((o) => o.status),
    ['disabled', 'disabled', 'applied', 'disabled'],
  )
  assert.equal(cancel.operations[1], off)
  assert.equal(cancel.operations[2], caption)
  assert.equal(cancel.operations[3].autoPlan, undefined)
  const next = followUp('恢复上一条', project(...cancel.operations), cancel.ids)!
  assert.deepEqual(
    next.operations.map((o) => o.status),
    ['applied', 'disabled', 'applied', 'applied'],
  )
  assert.throws(() => followUp('恢复上一条', p, ['m', 'v']), /没有被停用/)
  assert.throws(() => followUp('取消刚才的操作', p, ['off']), /已全部停用/)
  const cut: Operation = { ...off, kind: 'cut', end: 20 }
  assert.throws(() => change('恢复上一条', cut), /删除整个视频/)
  assert.throws(() => change('恢复上一条', { ...off, kind: 'music', assetId: 'missing' }), /背景音乐/)
  const detached: Operation = { ...music, detached: true, status: 'applied', autoPlan: undefined }
  const slow: Operation = { ...off, kind: 'speed', value: 0.5 }
  const restored = followUp('恢复上一条', project(detached, slow), [slow.id])!
  assert.equal(compile(project(...restored.operations)).music[0].speed, 0.5)
  const duplicate = { ...detached, id: 'duplicate', status: 'disabled' as const }
  assert.throws(() => followUp('恢复上一条', project(detached, duplicate), [duplicate.id]), /多条分离/)
})

test('rejects stale, ambiguous, unsupported and compound references before any partial change', () => {
  const p = project(volume, music, caption)
  const before = structuredClone(p)
  assert.throws(() => followUp('改成 50%', p, []), /没有/)
  assert.throws(() => followUp('取消刚才的操作', p, ['v', 'gone']), /失效/)
  assert.throws(() => followUp('把刚才的音量改成 30%', p, ['gone', 'v']), /失效/)
  assert.throws(() => followUp('改成 30%', p, ['v', 'c']), /多条/)
  assert.throws(() => followUp('把刚才的音量改成 30%', p, ['v', 'm']), /多条/)
  assert.throws(() => followUp('把刚才的配乐音量改成 30%', p, ['v']), /匹配/)
  assert.throws(() => followUp('把刚才的字幕颜色改成蓝色', p, ['c']), /识别/)
  assert.throws(() => change('改成 2 秒', { ...volume, kind: 'cut' }), /不支持/)
  for (const bad of [
    '改成 30%，再做调色',
    '取消刚才的操作然后加字幕',
    '删除第一秒，改成 50%',
    '再小一点并且加音乐',
    '改成 70%再小一点',
    '改成 70% 和 20%',
  ])
    assert.throws(() => followUp(bad, p, ['v']), /分开|识别/, bad)
  assert.deepEqual(p, before)
})

test('hands ordinary edits, briefs and prior correction forms to their original handlers', () => {
  const p = project(volume, music, caption)
  for (const command of [
    '暂停',
    '撤销上一步',
    '删除上一秒',
    '剪掉开头两秒',
    '生成字幕',
    '刚才这段放慢到 0.8 倍速',
    '把刚才这段音量改成 20%',
    '把原声音量调到 60%',
    '全片音量改成 20%',
    '把第 2 秒到第 5 秒的音量改为 30%',
    '音量调到 50%',
    '这段调到 1.5 倍速',
    '加字幕“再小一点，取消刚才的操作”',
    '剪成 30 秒，保留重点，加配乐',
    '恢复刚才删掉的第三段停顿',
    '停一下，刚才删除的第三段停顿保留，背景音乐换成舒缓的，不需要转场了',
    '取消转场',
    '把配乐改成轻快的',
  ])
    assert.equal(followUp(command, p, ['m', 'v']), undefined, command)
})

test('the first standalone model request can set volume but cannot refer to a nonexistent edit', () => {
  assert.equal(followUp('原声音量改为四成', project(volume), [], true), undefined)
  assert.throws(() => followUp('把刚才的原声音量改为四成', project(volume), [], true), /上一条/)
  assert.throws(() => followUp('改为四成', project(volume), [], true), /上一条/)
})
