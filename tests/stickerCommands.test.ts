import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCommands } from '../src/core/commands'
import { blank, checkProject } from '../src/core/document'
import { newSticker } from '../src/core/layerEditing'
import { localStickerCommands, looksLikeStickerCommand } from '../src/core/stickerCommands'
import { stickerCatalog } from '../src/core/stickerCatalog'
import { stickerPlan } from '../src/core/stickerPlan'
import type { Asset, Clip, Project } from '../src/core/types'

const video: Asset = {
  id: 'main',
  path: 'screen.mp4',
  name: 'screen.mp4',
  duration: 12,
  kind: 'video',
  width: 1280,
  height: 720,
  fps: 30,
  hasAudio: false,
  url: '',
}
const heart: Asset = {
  ...video,
  id: 'heart-id',
  path: 'heart.gif',
  name: '心跳.gif',
  gif: true,
  duration: 0.4,
}
const leaf: Asset = { ...video, id: 'leaf-id', path: 'leaf.png', name: '树叶.png', still: true }
const project: Project = {
  ...blank(),
  assets: [video, heart, leaf],
  mediaRoles: { [leaf.id]: 'sticker' },
  sequence: [video.id],
}
const timeline = checkProject(project)
const placed = newSticker(timeline, heart, 3, 8)
const edited = { ...project, operations: [placed] }
const parse = (s: string, p: Project = project, active?: string, selected?: Clip) =>
  localStickerCommands(s, p, checkProject(p), 1, selected, active)

test('a beating heart resolves to the animated catalog sticker at the requested output seconds and corner', () => {
  for (const prompt of [
    '第 2 到 5 秒右上角放一个跳动的爱心',
    '第 2 到 5 秒在右上角放一个跳动的爱心',
    '第二到五秒,右上角放一个跳动的爱心。',
    '请在第二秒至第五秒，画面右上角加一张心跳贴纸',
    '从第2秒开始，右上角贴一个红心，持续3秒',
    '00:02~00:05在右上方插入一枚“爱心”',
  ]) {
    const steps = parse(prompt)
    assert.deepEqual(steps, [{ kind: 'sticker', assetId: 'builtin:heart', start: 2, end: 5, x: 82, y: 18 }])
    const [op] = stickerPlan(project, timeline, steps!, prompt)
    assert.equal(op.kind, 'overlay')
    assert.equal(op.status, 'pending')
    assert.equal(op.layer?.sticker, true)
    assert.equal(op.end - op.start, 3)
  }
  for (const { key, name } of stickerCatalog)
    assert.equal(parse('添加一个' + name + '贴纸')![0].assetId, 'builtin:' + key)
})

test('selected interval, track, transforms and intro are editable and a sticker can use the timeline tail', () => {
  const selection = { ...timeline.clips[0], start: 2.5, end: 6 }
  const prompt = '在选区内添加一个摇摆笑脸贴纸，叠加轨2，缩放25%，旋转-15°，不透明度80%，淡入'
  const steps = parse(prompt, project, undefined, selection)
  assert.deepEqual(steps, [
    {
      kind: 'sticker',
      assetId: 'builtin:smile',
      start: 2.5,
      end: 6,
      track: 2,
      scale: 25,
      rotation: -15,
      opacity: 80,
      intro: '淡入',
    },
  ])
  const [op] = stickerPlan(project, timeline, steps!, prompt)
  assert.equal(op.layer!.keys![0].opacity, 0)
  assert.equal(op.layer!.keys!.at(-1)!.opacity, 80)
  assert.deepEqual(parse('最后2秒在第三条叠加轨加皇冠，居中弹入'), [
    { kind: 'sticker', assetId: 'builtin:crown', start: 10, end: 12, track: 3, x: 50, y: 50, intro: '弹入' },
  ])
  assert.deepEqual(parse('第11秒加星星'), [{ kind: 'sticker', assetId: 'builtin:star', start: 11, end: 12 }])
  assert.throws(() => parse('在选区加星星'), /选/)
})

test('movement keys are relative to the requested duration and retain an existing sticker identity', () => {
  const keys = [
    { time: 0, x: 18, y: 82 },
    { time: 3, x: 82, y: 18 },
  ]
  for (const prompt of [
    '第2到5秒放一个爱心，从左下角移到右上角',
    '第2秒左下角放一个心跳贴纸，到第5秒移动到右上角',
  ]) {
    const instruction = parse(prompt)![0]
    assert.deepEqual(instruction.keys, keys)
    assert.deepEqual(stickerPlan(project, timeline, [instruction], prompt)[0].layer!.keys, keys)
  }
  assert.deepEqual(parse('第2到5秒加星星，关键帧从 X18% Y82% 移动到 X82% Y18%')![0].keys, keys)
  assert.deepEqual(parse('让它从左下角移到右上角', edited, placed.id)![0].keys, [
    { time: 0, x: 18, y: 82 },
    { time: 5, x: 82, y: 18 },
  ])
  const instruction = parse('让爱心从左到右移动', edited)![0]
  assert.equal(instruction.target, placed.id)
  assert.deepEqual(instruction.keys, [
    { time: 0, x: 18, y: 50 },
    { time: 5, x: 82, y: 50 },
  ])
})

test('named replacements, active references and property changes never become duplicate insertions', () => {
  const expected = { kind: 'sticker', target: placed.id }
  assert.deepEqual(parse('把刚才的爱心换成星星，移到左下角', edited), [
    { ...expected, assetId: 'builtin:star', x: 18, y: 82 },
  ])
  assert.deepEqual(parse('把爱心缩放到50%', edited), [{ ...expected, scale: 50 }])
  assert.deepEqual(parse('把它移到左下角', edited, placed.id), [{ ...expected, x: 18, y: 82 }])
  assert.deepEqual(parse('换成星星', edited, placed.id), [{ ...expected, assetId: 'builtin:star' }])
  assert.deepEqual(parse('把贴纸移到叠加轨3', edited, placed.id), [{ ...expected, track: 3 }])
  assert.deepEqual(parse('把爱心时长改为4秒', edited), [{ ...expected, start: 3, end: 7 }])
  assert.deepEqual(parse('给刚才的爱心加弹入动画', edited), [{ ...expected, intro: '弹入' }])
  const second = newSticker(timeline, heart, 8, 10)
  const both = { ...edited, operations: [placed, second] }
  assert.throws(() => parse('把爱心移到左下角', both), /多张/)
  assert.deepEqual(parse('把爱心移到左下角', both, second.id), [
    { ...expected, target: second.id, x: 18, y: 82 },
  ])
  assert.throws(() => parse('把它移到左下角', both, 'absent'), /失效/)
  assert.throws(() => parse('把爱心换成星星'), /目标贴纸/)
})

test('only local, unambiguous sticker names are resolved and quoted names remain literal', () => {
  const named = { ...leaf, name: '加字幕，删掉2秒.png' }
  const custom = { ...project, assets: [video, named] }
  const step = [{ kind: 'sticker', assetId: leaf.id, start: 1, end: 4 }]
  assert.deepEqual(parse('添加树叶贴纸'), step)
  assert.deepEqual(parse('加贴纸“树叶.png”'), step)
  assert.deepEqual(parse('添加贴纸“加字幕，删掉2秒.png”', custom), step)
  for (const p of [
    { ...project, mediaRoles: { [leaf.id]: 'broll' as const } },
    { ...project, assets: [video, { ...leaf, offline: true as const }] },
  ])
    assert.throws(() => parse('添加贴纸“树叶”', p), /找不到/)
  const duplicate = { ...leaf, id: 'leaf2' }
  assert.throws(
    () =>
      parse('添加贴纸“树叶”', {
        ...project,
        assets: [...project.assets, duplicate],
        mediaRoles: { ...project.mediaRoles, [duplicate.id]: 'sticker' },
      }),
    /同名/,
  )
})

test('unrelated commands remain untouched and ambiguous instructions are rejected as a whole', () => {
  for (const prompt of [
    '第2到5秒字幕“加爱心贴纸”',
    '把字幕改成“爱心”',
    '配乐换成星星',
    '添加闪电转场',
    '添加心跳音效',
    '请注意删除第1到第2秒',
    '缩放1.2倍',
    '把原声调到50%',
    '在这里分割',
    '添加文字“右上角加爱心”',
    '删除前两秒',
  ]) {
    assert.equal(looksLikeStickerCommand(prompt, placed.id), false, prompt)
    assert.equal(parse(prompt, edited, placed.id), undefined, prompt)
  }
  for (const prompt of [
    '删除第 2 到 5 秒的爱心',
    '不要加爱心贴纸',
    '添加爱心，关键帧',
    '添加爱心，入场动画',
    '给星星换成爱心，再换成皇冠',
    '添加贴纸',
    '添加一个爱心和一颗星星',
    '加一个爱心贴纸，删除前两秒',
    '第2到13秒放星星',
    '第4秒到第2秒放星星',
    '从第1秒开始加爱心贴纸，持续0秒',
    '加爱心贴纸，不明指令',
    '加贴纸“未知”',
  ]) {
    assert.throws(() => parse(prompt), Error, prompt)
  }
})

test('sticker edits never become cuts, zooms or duplicate insertions on the main sequence', () => {
  for (const prompt of [
    '去除第2到5秒的爱心',
    '裁掉第2到5秒的爱心',
    '切掉第2到5秒的爱心',
    '删除第2到5秒的爱心，然后第7秒添加字幕“字幕”',
    '把爱心放大',
  ]) {
    assert.throws(() => parse(prompt, edited), Error, prompt)
    assert.throws(() => parseCommands(prompt, edited, 0), /贴纸/, prompt)
  }
  assert.throws(() => parse('把它放大', edited, placed.id))
  assert.deepEqual(parse('把爱心放在右上角', edited), [{ kind: 'sticker', target: placed.id, x: 82, y: 18 }])
  assert.deepEqual(parse('把它放大到40%', edited, placed.id), [
    { kind: 'sticker', target: placed.id, scale: 40 },
  ])
  assert.equal(looksLikeStickerCommand('加字幕“去除爱心，然后放大星星”'), false)
})

test('automatic placement respects later retained and explicit tracks without reordering the review', () => {
  const stock = { kind: 'sticker', assetId: 'builtin:star', start: 3, end: 6 }
  const edit = { kind: 'sticker', target: placed.id, x: 20 }
  const drafts = stickerPlan(edited, checkProject(edited), [stock, edit, { ...stock, track: 2 }], '')
  assert.deepEqual(
    drafts.map((o) => o.layer!.track),
    [3, 1, 2],
  )
  assert.equal(drafts[1].id, placed.id)
  assert.throws(
    () => stickerPlan(edited, checkProject(edited), [{ ...stock, track: 1 }, edit], ''),
    /已有画面/,
  )
})

test('Mandarin speech recognition variants of 星星 still target the existing star for motion', () => {
  const star = { ...leaf, id: 'star', name: '星星.png' }
  const item = newSticker(timeline, star, 2, 5)
  const p = { ...project, assets: [...project.assets, star], operations: [item] }
  for (const word of ['星星', '星形', '星型']) {
    const step = parse('让' + word + '从左下角移到右上角。', p)![0]
    assert.equal(step.target, item.id)
    assert.deepEqual(step.keys, [
      { time: 0, x: 18, y: 82 },
      { time: 3, x: 82, y: 18 },
    ])
  }
})
