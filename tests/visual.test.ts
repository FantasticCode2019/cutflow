import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from '../src/core/document'
import { finishingOps, isOverlayRequest } from '../src/core/finishing'
import { priorSteps } from '../src/core/history'
import { markPlan, replan } from '../src/core/replan'
import { compile } from '../src/core/timeline'
import type { Asset, Project } from '../src/core/types'
import {
  describePoster,
  posterSize,
  searchAssets,
  visualDistance,
  visualMentions,
  type Visual,
} from '../src/core/visual'
import { projectText } from '../src/desktop/projectStore'

const { width, height } = posterSize
const red = [255, 0, 0],
  blue = [0, 0, 255],
  black = [0, 0, 0],
  white = [255, 255, 255]
function poster(pixel: (x: number, y: number) => number[]) {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y)
      data.set([b, g, r, 255], 4 * (y * width + x))
    }
  }
  const result = describePoster(data)
  assert.ok(result)
  return result
}
const primary = poster(() => red)
const secondary = poster(() => blue)
const gold = poster(() => [255, 190, 25])

test('poster analysis distinguishes hues, brightness, saturation, contrast and invalid bitmaps', () => {
  assert.equal(describePoster(new Uint8Array(10)), undefined)
  assert.ok(primary.tags.includes('红色') && primary.tags.includes('暖色'))
  assert.ok(secondary.tags.includes('蓝色') && secondary.tags.includes('冷色'))
  assert.ok(gold.tags.includes('明亮') && gold.tags.includes('鲜艳'))
  const split = poster((x) => (x < width / 2 ? white : black))
  assert.ok(split.tags.includes('黑白') && split.tags.includes('高反差'))
  assert.ok(poster(() => black).tags.includes('昏暗'))
  assert.ok(!poster(() => white).tags.includes('冷色'))
})

test('paired letterbox bars are ignored, asymmetric dark regions and spatial arrangement are retained', () => {
  const bars = poster((x, y) => (y < 5 || y >= height - 5 || x < 4 || x >= width - 4 ? black : red))
  assert.deepEqual(bars, primary)
  assert.ok(
    visualDistance(
      poster((_, y) => (y < 5 ? black : red)),
      primary,
    ) > 0,
  )
  const left = poster((x) => (x < width / 2 ? blue : red))
  const right = poster((x) => (x < width / 2 ? red : blue))
  assert.deepEqual(left.palette, right.palette)
  assert.ok(visualDistance(left, right) > 0)
  assert.equal(visualDistance(left, left), 0)
  assert.equal(visualDistance(left, right), visualDistance(right, left))
})

function asset(id: string, visual?: Visual): Asset {
  return {
    id,
    name: id + '.mp4',
    path: id,
    kind: 'video',
    duration: 12,
    hasAudio: true,
    width: 640,
    height: 360,
    fps: 30,
    url: '',
    visual,
  }
}
const main = asset('A', primary)
const b = asset('shot-2', secondary)
const c = asset('shot-3', gold)
const d = { ...asset('shot-4', primary), still: true }

test('search composes complete visual terms, names, media filters and independent similarity references', () => {
  const missing = asset('no-preview')
  const audio: Asset = { ...asset('song'), kind: 'audio' }
  const assets = [main, b, c, d, missing, audio]
  const find = (query: string, filter = '全部', tag = '') => searchAssets(assets, query, filter, tag)
  assert.deepEqual(find('明亮 暖色'), [c])
  assert.deepEqual(find('明亮暖色调'), [c])
  assert.deepEqual(find('shot BLUE'), [b])
  assert.deepEqual(find('冷色海岸'), [])
  assert.deepEqual(find('', '图片', '红色'), [d])
  assert.deepEqual(find('暖色', '视频'), [main, c])
  assert.deepEqual(find('SONG', '音频'), [audio])
  assert.deepEqual(find('preview'), [missing])
  assert.deepEqual(searchAssets(assets, '', '全部', '', main), [d, c, b])
  assert.deepEqual(searchAssets(assets, '', '视频', '冷色', main), [b])
  assert.deepEqual(assets, [main, b, c, d, missing, audio])
})

const project: Project = { ...blank(), assets: [main, b, c, d], sequence: [main.id] }
function overlay(p: Project, text: string) {
  return finishingOps(p, compile(p), 'overlay', text)
}

test('specific overlay instructions strictly filter by pixels, reject unsupported edits and survive replanning', () => {
  for (const prompt of [
    '自动匹配冷色的画面',
    '插入冷色调补充画面',
    '添加蓝色B-roll',
    '匹配补充画面',
    '匹配画面',
  ])
    assert.ok(isOverlayRequest(prompt))
  for (const prompt of ['匹配海边画面', '添加暖色调色', '匹配暖色并删除画面', '不要添加红色画面'])
    assert.ok(!isOverlayRequest(prompt))
  const p = { ...project, assets: [...project.assets, asset('蓝色', primary)] }
  const plan = markPlan(overlay(p, '自动匹配蓝色的补充画面。'), 'match')
  assert.deepEqual(
    plan.map((op) => op.assetId),
    [b.id],
  )
  assert.deepEqual(replan({ ...p, operations: plan }).operations, plan)
  assert.throws(() => overlay(p, '匹配绿色画面'), /绿色/)
  assert.throws(() => overlay(p, '匹配明亮冷色画面'), /明亮/)
  assert.deepEqual(
    overlay(p, '添加明亮暖色画面').map((o) => o.assetId),
    [c.id],
  )
})

test('visible transcript colors anchor neutral filenames, without leaking features into project or undo', () => {
  assert.deepEqual(visualMentions('蓝色调的光 and a red door, RED, incredible'), ['蓝色', '红色'])
  const p: Project = {
    ...project,
    operations: [{ id: 'cut', kind: 'cut', start: 0, end: 3, status: 'applied' }],
    transcript: [
      { id: 'gone', start: 1, end: 2, text: 'red' },
      { id: 'line', start: 5, end: 7, text: '蓝色的灯光' },
    ],
  }
  assert.deepEqual(
    overlay(p, '匹配画面').map((op) => [op.assetId, op.start]),
    [[b.id, 5]],
  )
  const serialized = projectText(
    p,
    priorSteps([
      { action: '导入', project },
      { action: '剪辑', project: p },
    ]),
  )
  assert.doesNotMatch(serialized, /"visual"|"cells"|"palette"/)
})
