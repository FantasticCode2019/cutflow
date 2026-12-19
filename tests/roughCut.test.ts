import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, checkProject } from '../src/core/document'
import { parseBrief, roughCut } from '../src/core/roughCut'
import { withTranscript } from '../src/core/scriptEdits'
import type { Asset, Cue, Operation, Project } from '../src/core/types'

const example =
  '帮我剪辑成一个 60 秒的产品介绍视频，去掉无效停顿，保留产品演示的关键部分，添加中文字幕、轻快的背景音乐，最后输出 16:9 的视频。'

function asset(id: string, name: string, duration: number, kind: Asset['kind'] = 'video'): Asset {
  return { id, name, kind, duration, path: name, url: '', fps: 30, width: 1280, height: 720, hasAudio: true }
}
const source = asset('main', '主轨.mp4', 18)
const upbeat = asset('happy', 'sunny-upbeat.wav', 7, 'audio')
const line = (id: string, start: number, end: number, text: string): Cue => ({ id, start, end, text })
const gap: Operation = { id: 'gap', kind: 'cut', start: 4, end: 5, status: 'pending', prompt: '删除静音' }
function project(cues: Cue[], extra: Partial<Project> = {}): Project {
  const p = { ...blank(), assets: [source], sequence: [source.id], ...extra }
  return { ...p, ...withTranscript(p, cues) }
}
function applied(p: Project, steps: Operation[]) {
  const old = new Set(p.operations.map((o) => o.id))
  assert.ok(steps.every((o) => !old.has(o.id) && o.status === 'pending' && o.kind !== 'caption'))
  assert.deepEqual(checkProject({ ...p, operations: [...p.operations, ...steps] }), checkProject(p))
  return checkProject({
    ...p,
    operations: [...p.operations, ...steps.map((o) => ({ ...o, status: 'applied' as const }))],
  })
}

test('parses the documented product briefing and keeps unrelated single commands out', () => {
  assert.deepEqual(parseBrief(example), {
    seconds: 60,
    ratio: '16:9',
    language: 'zh',
    captions: true,
    silence: true,
    music: true,
    fade: false,
    motion: false,
    overlay: false,
    prompt: example,
  })
  for (const prompt of [
    '剪掉开头2秒',
    '提取重点5秒',
    '精简到5秒',
    '把视频剪成60秒',
    '先删掉前 2 秒，再加配乐',
    '帮我剪辑产品介绍，加字幕和音乐',
    '把选中片段剪成3秒并加字幕',
    '添加字幕“剪成 60 秒的产品短片”',
    '添加字幕：剪成 60 秒的产品短片',
    '制作一个5秒的字幕',
    '不要把视频剪成 10 秒，加音乐',
    '粗剪0秒，加字幕',
  ])
    assert.equal(parseBrief(prompt), null, prompt)
})

test('recognizes spoken duration, English captions, optional finishes, aspect ratio and negation', () => {
  const prompt =
    '将整个视频精简到一分三十秒，添加英文字幕、过黑转场、推镜和 B-roll，不要配乐，不用去掉停顿，输出竖屏。'
  assert.deepEqual(parseBrief(prompt), {
    seconds: 90,
    ratio: '9:16',
    language: 'en',
    captions: true,
    silence: false,
    music: false,
    fade: true,
    motion: true,
    overlay: true,
    prompt,
  })
  const auto = parseBrief('粗剪一个 １２．５ 秒的短片，加字幕，自动配乐，比例 １：１')!
  assert.equal(auto.seconds, 12.5)
  assert.equal(auto.language, 'auto')
  assert.equal(auto.ratio, '1:1')
  assert.equal(auto.music, true)
  assert.equal(parseBrief('帮我做一个1.5分钟的产品演示短片，配上音乐')?.seconds, 90)
})

test('product brief favors demonstrations over unrelated high-scoring commentary', () => {
  const p = project(
    [
      line('report', 0, 30, '结果显示订单增长 85%，销售额增加了 20 万，重点数据如下。'),
      line('demo', 30, 60, '演示如何创建工程。'),
      line('intro', 60, 90, '大家好，欢迎收看！'),
      line('click', 90, 120, '点击导出按钮。'),
    ],
    { assets: [{ ...source, duration: 120 }, asset('calm', 'calm.wav', 60, 'audio'), upbeat] },
  )
  const original = structuredClone(p)
  const { operations, warnings } = roughCut(p, parseBrief(example)!, [])
  assert.deepEqual(p, original)
  assert.deepEqual(warnings, [])
  const result = applied(p, operations)
  assert.equal(result.duration, 60)
  assert.deepEqual(
    result.captions.map((c) => [c.start, c.end, c.text]),
    [
      [0, 30, '演示如何创建工程。'],
      [30, 60, '点击导出按钮。'],
    ],
  )
  assert.deepEqual(
    result.music.map((m) => [m.assetId, m.start, m.end]),
    [['happy', 0, 60]],
  )
})

test('simulates only new silence cuts before ranking and anchors finishing to the final retimed picture', () => {
  const p = project(
    [
      line('money', 1, 3, '今年的利润增长了 42%，结果超出全部预期。'),
      line('demo', 3, 6, '演示如何导入素材'),
      line('button', 6, 10, '点击导出按钮'),
      line('outro', 12, 17, '感谢观看'),
    ],
    {
      assets: [source, upbeat, asset('insert', '导出按钮.mp4', 1.5)],
      operations: [
        { id: 'already-cut', kind: 'cut', status: 'applied', start: 0, end: 1 },
        { id: 'speed', kind: 'speed', value: 2, status: 'applied', start: 6, end: 10 },
        { id: 'paused', kind: 'cut', status: 'pending', start: 6, end: 10 },
      ],
    },
  )
  const original = structuredClone(p)
  const brief = parseBrief(
    '把成片精简到4秒，重点保留产品演示，删除静音，配乐，加推镜和过黑转场，自动匹配补充画面。',
  )!
  const { operations, warnings } = roughCut(p, brief, [
    { ...gap, id: 'hidden', start: 0.1, end: 0.6 },
    gap,
    gap,
  ])
  assert.deepEqual(p, original)
  assert.deepEqual(warnings, [])
  assert.equal(operations[0].id, 'gap')
  assert.deepEqual(
    operations.filter((o) => o.kind === 'cut').map((o) => [o.start, o.end]),
    [
      [4, 5],
      [0, 3],
      [10, 18],
    ],
  )
  const result = applied(p, operations)
  assert.equal(result.duration, 4)
  assert.deepEqual(
    result.captions.map((c) => [c.start, c.end]),
    [
      [0, 2],
      [2, 4],
    ],
  )
  assert.deepEqual(
    result.music.map((m) => [m.start, m.end]),
    [[0, 4]],
  )
  assert.deepEqual(
    result.overlays?.map((o) => [o.start, o.end]),
    [[2, 3.5]],
  )
  assert.deepEqual(
    result.fades?.map((f) => [f.start, f.end]),
    [[0.75, 1.25]],
  )
  assert.ok(result.clips.some((c) => c.motion === 1.08))
})

test('missing music and B-roll warn without losing the edit or cutting unrequested silence', () => {
  const p = project([line('take', 2, 6, '完成产品演示')])
  const result = roughCut(p, parseBrief('帮我剪成4秒的产品视频，加配乐和 B-roll')!, [gap])
  assert.equal(result.warnings.length, 2)
  assert.match(result.warnings.join(''), /音频/)
  assert.match(result.warnings.join(''), /补充画面/)
  assert.ok(!result.operations.some((o) => o.id === gap.id))
  assert.equal(applied(p, result.operations).duration, 4)
})

test('an already-trimmed picture can proceed directly to music or return an empty queue', () => {
  const p = project([line('full', 0, 18, '产品使用方法')], { assets: [source, upbeat] })
  const simple = roughCut(p, parseBrief('剪成18秒的产品介绍视频，输出横屏')!)
  assert.deepEqual(simple.operations, [])
  const { operations } = roughCut(p, parseBrief('剪成18秒的产品介绍视频，自动配乐')!)
  assert.deepEqual(
    operations.map((o) => o.kind),
    ['music'],
  )
  assert.equal(applied(p, operations).duration, 18)
})

test('missing demo keywords produce an explicit fallback notice', () => {
  const p = project([line('topic', 3, 4, '快速整理项目文件的方法')])
  const result = roughCut(p, parseBrief('精简到3秒，保留产品演示重点')!)
  assert.match(result.warnings.join(''), /产品演示/)
  assert.equal(applied(p, result.operations).duration, 1)
})

test('unavailable speech or an impossible budget fails clearly before any queue is returned', () => {
  const brief = parseBrief('精简到1秒，保留重点')!
  assert.throws(() => roughCut(blank(), brief), /逐字稿/)
  const p = project([line('long', 0, 2, '这是一句较长的话。')])
  assert.throws(() => roughCut(p, brief), /完整语句/)
  const fillers = project([line('hesitation', 0, 0.5, '嗯…')])
  assert.throws(() => roughCut(fillers, brief), /完整语句/)
  assert.throws(
    () => roughCut(p, { ...brief, seconds: 3, silence: true }, [{ ...gap, start: 0, end: 2 }]),
    /完整语句/,
  )
})

test('a compound brief applies effects to the selected output, including unpunctuated conjunctions', () => {
  const p = project([line('a', 2, 4, '产品演示一'), line('b', 8, 10, '产品演示二')])
  const original = structuredClone(p)
  const brief = parseBrief('剪成4秒的产品演示，添加中文字幕，开头 1 秒加马赛克并对全片音频降噪，不要防抖')!
  assert.equal(brief.captions, true)
  const { operations, warnings } = roughCut(p, brief)
  assert.deepEqual(warnings, [])
  assert.deepEqual(p, original)
  assert.deepEqual(
    applied(p, operations).effects?.map(({ effect, start, end }) => [effect, start, end]),
    [
      ['mosaic', 0, 1],
      ['noise', 0, 4],
    ],
  )
  const extras = parseBrief('剪成4秒，马赛克和视频降噪、镜头防抖')!
  assert.deepEqual(
    applied(p, roughCut(p, extras).operations).effects?.map((x) => x.effect),
    ['mosaic', 'denoise', 'stabilize'],
  )
})

test('a named transition is not silently converted to a fade through black', () => {
  const p = project([line('a', 1, 3, '演示第一步'), line('b', 7, 9, '演示第二步')])
  const { operations } = roughCut(p, parseBrief('剪成四秒，加向左擦除转场')!)
  const result = applied(p, operations)
  assert.equal(result.transitions?.[0].style, 'wipeleft')
  assert.equal(result.fades, undefined)
})

test('unrecognized rough-cut requirements stop the entire request before analysis', () => {
  for (const text of [
    '剪成4秒，加字幕，自动修复人像',
    '剪成4秒的短片，给人脸自动跟踪打马赛克',
    '剪成4秒，加字幕并换天空',
    '剪成4秒的产品视频，加字幕“换脸”',
  ]) {
    assert.throws(() => parseBrief(text), /粗剪未识别.*未执行/, text)
  }
})

test('effect options are shared by standalone and rough-cut commands', () => {
  const p = project([line('a', 1, 3, '演示第一步'), line('b', 7, 9, '演示第二步')])
  const brief = parseBrief('剪成四秒，溶解转场时长0.8秒，马赛克，宽度40%，高度20%，音频降噪18分贝')!
  const { operations } = roughCut(p, brief)
  const result = applied(p, operations)
  assert.equal(result.transitions?.[0].duration, 0.8)
  assert.deepEqual(
    result.effects?.map((o) => o.params),
    [{ x: 50, y: 50, width: 40, height: 20, block: 18 }, { reduction: 18 }],
  )
  assert.throws(() => parseBrief('剪成4秒，加马赛克宽度150%，加字幕'), /宽度/)
})
