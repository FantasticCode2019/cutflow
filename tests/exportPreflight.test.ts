import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultCaptionStyle } from '../src/core/captionStyle'
import { blank, checkProject } from '../src/core/document'
import { frameClock } from '../src/core/encoding'
import { exportPreflight } from '../src/core/exportPreflight'
import { defaultChannel } from '../src/core/mixer'
import type { Asset, Operation, Project, VideoLayer } from '../src/core/types'
import { movieSources } from '../src/desktop/media/renderInputs'

const size = { width: 1920, height: 1080 }
const asset: Asset = {
  id: 'v',
  url: '',
  kind: 'video',
  name: 'main.mp4',
  path: 'main.mp4',
  duration: 4,
  fps: 30,
  ...size,
  hasAudio: true,
}
const still: Asset = {
  ...asset,
  id: 'heart',
  name: 'heart.gif',
  path: 'heart.gif',
  duration: 0.4,
  gif: true,
  hasAudio: false,
  width: 100,
  height: 100,
}
const base: Project = { ...blank(), assets: [asset, still], sequence: ['v'] }
const inspect = (project: Project, selection?: [number, number], fps = 30) =>
  exportPreflight(project, checkProject(project), size, fps, selection)
const timing = { start: 0, end: 2, status: 'applied' as const }
const caption: Operation = { ...timing, kind: 'caption', id: 'title', text: '普通字幕' }
const layer: VideoLayer = { track: 1, sticker: true, x: 50, y: 50, scale: 12, rotation: 0, opacity: 100 }
const sticker: Operation = { ...timing, kind: 'overlay', id: 'sticker', assetId: still.id, layer }
const project = (...operations: Operation[]) => ({ ...base, operations })

test('preflight validates the actual frame clock, including sub-frame and NTSC boundaries', () => {
  for (const selection of [
    [0.001, 0.01],
    [0, 4.1],
    [1, 1],
    [-1, 3],
    [2, 1],
    [0, NaN],
  ] as [number, number][]) {
    const issues = inspect(base, selection)
    assert.equal(issues[0]?.kind, 'selection')
    assert.equal(issues[0].blocking, true)
  }
  assert.equal(inspect(blank())[0].blocking, true)
  assert.equal(inspect(base, undefined, 1)[0].blocking, true)
  assert.equal(inspect({ ...base, assets: [{ ...asset, duration: 0.001 }] })[0].blocking, true)
  const start = 1 / frameClock(29.97).fps
  assert.deepEqual(inspect(base, [0, start], 29.97), [])
  assert.deepEqual(inspect(base, [start, start + 0.001], 29.97), [])
  assert.equal(inspect(base, [start + 0.0001, start + 0.001], 29.97)[0].blocking, true)
})

test('offline diagnostics match render dependencies after cropping, muted buses and hidden overlays', () => {
  const missing: Asset = { ...asset, id: 'before', offline: true, duration: 10800.143, name: '前段.mp4' }
  const silent: Asset = { ...asset, kind: 'audio', id: 'song', offline: true, name: '音乐.mp3' }
  const b = missing.duration
  const p: Project = {
    ...base,
    sequence: [missing.id, asset.id],
    assets: [missing, asset, { ...still, offline: true }, silent],
    mixer: { music: { ...defaultChannel(), muted: true } },
    operations: [
      { ...sticker, start: b, end: b + 2, layer: { ...layer, opacity: 0 } },
      { ...timing, start: b, end: b + 2, kind: 'music', id: 'm', assetId: silent.id },
    ],
  }
  const selection: [number, number] = [b + 0.2, b + 1]
  const original = structuredClone(p)
  assert.equal(inspect(p).length, 1)
  assert.match(inspect(p)[0].message, /前段.mp4/)
  const visible = {
    ...p,
    mixer: undefined,
    operations: [{ ...sticker, start: b, end: b + 2 }, p.operations[1]],
  }
  for (const fps of [30, 29.97, 59.94]) {
    assert.deepEqual(inspect(p, selection, fps), [])
    assert.doesNotThrow(() => movieSources(p.assets, checkProject(p), fps, selection))
    const issues = inspect(visible, selection, fps)
    const clock = frameClock(fps)
    assert.equal(issues.length, 2)
    assert.ok(
      issues.every(
        (i) => i.blocking && i.kind === 'offline' && i.start === clock.first(selection[0]) / clock.fps,
      ),
    )
    assert.match(issues[0].message, /heart.gif/)
    assert.match(issues[1].message, /音乐.mp3/)
    assert.throws(
      () => movieSources(visible.assets, checkProject(visible), fps, selection),
      /heart.gif、音乐.mp3/,
    )
  }
  assert.deepEqual(p, original)
})

test('caption overlap follows replacement order and half-open output frames, even when positions differ', () => {
  const first = { ...caption, start: 1, captionStyle: { ...defaultCaptionStyle(), y: 20 } }
  const later = { ...caption, id: 'later', start: 0.5, end: 1.01 }
  const issue = inspect(project(first, later))
  assert.equal(issue.length, 1)
  assert.deepEqual(
    [issue[0].kind, issue[0].blocking, issue[0].start, issue[0].end],
    ['overlap', false, 1, 31 / 30],
  )
  assert.match(issue[0].message, /字幕 2.*覆盖.*字幕 1/)
  assert.deepEqual(inspect(project({ ...first, start: 1.001 }, later)), [])
  assert.deepEqual(inspect(project({ ...first, status: 'disabled' }, later)), [])
  assert.deepEqual(inspect(project(first, later), [2, 3]), [])
  assert.deepEqual(
    inspect(project(first, later), [0, 1]).map((i) => i.kind),
    ['caption'],
  )
  const clipped = inspect(project(caption), [0.1, 1])
  assert.match(clipped[0].message, /选区/)
  assert.equal(clipped[0].start, 0.1)
  assert.equal(clipped[0].end, 1)
})

test('caption hints distinguish fitted styles and unstyled overflow without changing the document', () => {
  const styled = { ...caption, captionStyle: defaultCaptionStyle() }
  assert.deepEqual(inspect(project(styled)), [])
  const edge = { ...styled, captionStyle: { ...defaultCaptionStyle(), x: 0, y: 0 } }
  const p = project(edge)
  const saved = structuredClone(p)
  const issue = inspect(p)[0]
  assert.match(issue.message, /安全区/)
  assert.equal(issue.blocking, false)
  assert.deepEqual(p, saved)
  assert.match(inspect(project({ ...caption, text: '字\n'.repeat(16) }))[0].message, /安全区/)
  assert.match(inspect(project({ ...styled, text: '字\n'.repeat(16) }))[0].message, /缩小字号/)
})

test('picture overlap honors output layer order, transparency, aspect ratio, position and caption priority', () => {
  const top = { ...sticker, id: 'top', layer: { ...layer, track: 2 } }
  const pip: Operation = {
    ...timing,
    id: 'picture',
    kind: 'effect',
    effect: 'pip',
    assetId: 'v',
    params: { width: 32, x: 50, y: 50, opacity: 100, offset: 0 },
  }
  assert.match(inspect(project(top, sticker))[0].message, /贴纸 2.*贴纸 1/)
  assert.match(inspect(project(pip, sticker))[0].message, /画中画.*贴纸 1/)
  assert.deepEqual(inspect(project(pip, { ...sticker, layer: { ...layer, y: 15 } })), [])
  assert.deepEqual(inspect(project({ ...top, layer: { ...top.layer, opacity: 0 } }, sticker)), [])
  assert.deepEqual(inspect(project({ ...top, layer: { ...top.layer, x: 70 } }, sticker)), [])
  assert.deepEqual(inspect(project(sticker, caption)), [])
  const low = { ...sticker, layer: { ...layer, y: 87 } }
  assert.match(inspect(project(caption, low))[0].message, /字幕 1.*贴纸 1/)
  assert.deepEqual(inspect(project(caption, { ...sticker, layer: undefined, assetId: 'v' })), [])
})

test('animated crossings use actual frame times and continuous sticker clocks after a split', () => {
  const moving: Operation = {
    ...sticker,
    id: 'anim',
    start: 1,
    end: 3,
    mediaOffset: 1,
    layer: {
      ...layer,
      track: 2,
      keys: [
        { time: 1, x: 10, y: 50 },
        { time: 3, x: 90, y: 50 },
      ],
    },
  }
  const p = project({ ...sticker, end: 3 }, moving)
  const issue = inspect(p)[0]
  assert.ok(issue.start! > 1.7 && issue.start! < 2.1)
  assert.equal(Math.round(issue.start! * 30), issue.start! * 30)
  assert.deepEqual(inspect(p, [1, 1.6]), [])
  assert.deepEqual(inspect(p, [2.4, 3]), [])
  const hold = structuredClone(p)
  hold.operations[1].layer!.keys![0].easing = 'hold'
  assert.deepEqual(inspect(hold), [])
})

test('preflight caps large collision reports and retains blocking items first', () => {
  const p = project(...Array.from({ length: 200 }, (_, i) => ({ ...caption, id: 'caption' + i })))
  p.assets = [{ ...asset, offline: true }]
  const report = inspect(p)
  assert.equal(report[0].kind, 'offline')
  assert.equal(report.length, 101)
  assert.match(report.at(-1)!.message, /仅显示 100 条/)
})
test('animated subtitles are composed above regular captions on the 30 fps graphics grid', () => {
  const animated: Operation = {
    ...timing,
    start: 0.01,
    end: 0.07,
    kind: 'effect',
    effect: 'subtitle',
    params: { style: 'karaoke' },
    text: '动态标题',
    id: 'anim',
  }
  const issue = inspect(project(animated, caption), undefined, 60)[0]
  assert.equal(issue.kind, 'overlap')
  assert.match(issue.message, /动画字幕.*字幕 1/)
  assert.equal(issue.start, 1 / 30)
  assert.equal(issue.end, 0.1)
  assert.deepEqual(inspect(project(animated, { ...caption, emphasis: true })), [])
})
