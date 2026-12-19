import assert from 'node:assert/strict'
import { test } from 'node:test'
import { replan, markPlan } from '../src/core/replan'
import { blank, checkProject } from '../src/core/document'
import { compile } from '../src/core/timeline'
import { parseBrief, roughCut } from '../src/core/roughCut'
import { finishingOps } from '../src/core/finishing'
import { defaults } from '../src/core/effects'
import { correctPlan } from '../src/core/commands'
import type { Asset, Operation, Project } from '../src/core/types'

function asset(id: string, kind: Asset['kind'] = 'video', duration = 12): Asset {
  return {
    id,
    kind,
    name: id + (kind === 'video' ? '.mp4' : '.wav'),
    hasAudio: true,
    duration,
    path: id,
    url: '',
    width: 320,
    height: 180,
    fps: 30,
  }
}
const p: Project = {
  ...blank(),
  sequence: ['main'],
  assets: [
    asset('main'),
    asset('coffee', 'video', 2),
    asset('harbour', 'video', 2),
    asset('happy', 'audio'),
    asset('calm', 'audio'),
  ],
}
const cut: Operation = { id: 'gap', kind: 'cut', start: 4, end: 6, status: 'pending', prompt: '删除静音' }
const music: Operation = {
  id: 'track',
  kind: 'music',
  start: 0,
  end: 12,
  status: 'pending',
  assetId: 'happy',
  value: 0.32,
}
const motion: Operation = { id: 'motion', kind: 'motion', start: 0, end: 12, value: 1.08, status: 'pending' }
const fade: Operation = { id: 'fade', kind: 'fade', start: 3.75, end: 6.25, status: 'pending' }
const overlay: Operation = {
  id: 'b',
  kind: 'overlay',
  start: 0,
  end: 2,
  status: 'pending',
  assetId: 'coffee',
}
const effect = (id: string): Operation => ({
  id,
  kind: 'effect',
  effect: id,
  params: defaults(id),
  start: 0,
  end: 12,
  status: 'pending',
})
const split = (start: number): Operation => ({
  id: 's' + start,
  kind: 'split',
  start,
  end: start,
  status: 'pending',
})
const pending = (...ops: Operation[]) => markPlan(ops, 'turn')
function apply(operations: Operation[]) {
  return compile({
    ...p,
    operations: operations.map((o) => (o.status === 'pending' ? { ...o, status: 'applied' } : o)),
  })
}

test('only generated finishing steps get a plan tag, never cuts, detached audio, layers or manual effects', () => {
  const other: Operation[] = [
    cut,
    split(3),
    effect('color'),
    { ...music, detached: true },
    { ...overlay, layer: { track: 1, x: 50, y: 50, scale: 30, opacity: 100, rotation: 0 } },
    { ...fade, status: 'applied' },
    { ...motion, status: 'disabled' },
  ]
  const auto = [music, fade, motion, overlay, effect('duck'), effect('transition')]
  const tagged = markPlan([...auto, ...other], 'turn')
  assert.deepEqual(
    tagged.slice(0, auto.length).map((o) => o.autoPlan),
    ['music', 'fade', 'motion', 'overlay', 'duck', 'transition'].map((kind) => ({ id: 'turn', kind })),
  )
  assert.deepEqual(tagged.slice(auto.length), other)
  assert.ok(auto.every((o) => !o.autoPlan))
  assert.deepEqual(markPlan(tagged, 'other'), tagged)
})

test('a paused rough cut uses the latest retained picture, keeps corrected music and does not resume', () => {
  const source: Project = {
    ...p,
    transcript: [
      { id: 'one', start: 1, end: 4, text: '演示第一步，点击 coffee 按钮。' },
      { id: 'two', start: 6, end: 9, text: '演示第二步，打开 harbour 面板。' },
    ],
  }
  const brief = parseBrief('剪成6秒，保留产品演示的关键部分，轻快配乐，过黑转场，推镜，匹配画面，自动闪避')!
  const ops = pending(...roughCut(source, brief).operations)
  assert.equal(replan({ ...source, operations: ops }).changed, 0)
  const corrected = correctPlan('背景音乐换成舒缓的，不需要转场了', { ...source, operations: ops })!
  const operations = corrected.operations.map((o) =>
    o.kind === 'cut' ? { ...o, status: 'disabled' as const } : o,
  )
  const old = structuredClone(operations)
  const result = replan({ ...source, operations })
  assert.deepEqual(operations, old)
  assert.ok(result.changed > 0)
  assert.ok(result.operations.every((o) => o.status !== 'applied'))
  const active = result.operations.filter((o) => o.status === 'pending')
  assert.deepEqual(
    active.filter((o) => o.kind === 'music').map((o) => [o.assetId, o.value, o.start, o.end]),
    [['calm', 0.18, 0, 12]],
  )
  assert.deepEqual(
    active.filter((o) => o.kind === 'motion').map((o) => [o.start, o.end]),
    [[0, 12]],
  )
  assert.deepEqual(
    active.filter((o) => o.effect === 'duck').map((o) => [o.start, o.end]),
    [[0, 12]],
  )
  assert.equal(
    active.some((o) => o.kind === 'fade'),
    false,
  )
  assert.equal(checkProject({ ...source, operations: result.operations }).duration, 12)
  assert.equal(replan({ ...source, operations: result.operations }).changed, 0)
})

test('only preceding pending edits supply joins, and stable IDs survive new earlier joins', () => {
  const original = pending(cut, fade)
  const draft = { ...p, operations: [split(2), ...original, split(10)] }
  const result = replan(draft)
  assert.equal(result.changed, 1)
  assert.equal(
    result.operations.find((o) => o.id === fade.id),
    original[1],
  )
  assert.deepEqual(
    result.operations
      .filter((o) => o.kind === 'fade')
      .map((o) => o.start)
      .sort(),
    [1.75, 3.75],
  )
  assert.equal(result.operations.at(-1), draft.operations.at(-1))
  assert.deepEqual(result, replan(draft))
  assert.equal(replan({ ...p, operations: result.operations }).changed, 0)
  assert.equal(new Set(result.operations.map((o) => o.id)).size, result.operations.length)
  assert.equal(apply(result.operations).fades?.length, 2)
})

test('new joins do not take a sibling ID when a speed change also retimes the original fade', () => {
  const speed: Operation = { kind: 'speed', start: 0, end: 4, status: 'pending', id: 'speed', value: 2 }
  const result = replan({ ...p, operations: pending(speed, split(2), cut, fade) })
  assert.equal(result.operations.find((o) => o.id === fade.id)?.start, 3.5)
  assert.equal(result.operations.filter((o) => o.kind === 'fade').length, 2)
})

test('a partially applied B-roll group does not redistribute the remaining footage on every resume', () => {
  const [first, last] = pending(...finishingOps(p, compile(p), 'overlay', '匹配画面'))
  const operations: Operation[] = [{ ...first, status: 'applied' }, last]
  const result = replan({ ...p, operations })
  assert.equal(result.changed, 0)
  assert.equal(result.operations[0], operations[0])
  assert.equal(result.operations[1], last)
})

test('retiming and speech changes regenerate B-roll from visible cues, reserving manual insertions', () => {
  const draft = {
    ...p,
    transcript: [
      { id: 'a', start: 4, end: 5, text: 'coffee' },
      { id: 'b', start: 7, end: 9, text: 'harbour' },
    ],
    operations: pending(cut, overlay),
  }
  const result = replan(draft)
  assert.equal(result.operations[0], cut)
  assert.deepEqual(
    result.operations.slice(1).map((o) => [o.id, o.assetId, o.start, o.end]),
    [['b', 'harbour', 7, 9]],
  )
  const fixed = { ...overlay, id: 'fixed', assetId: 'harbour', start: 7, end: 9 }
  const blocked = replan({ ...draft, operations: [...draft.operations, fixed] })
  assert.equal(blocked.operations.at(-1), fixed)
  assert.ok(!apply(blocked.operations).overlays?.some((o) => o.id === 'b' && o.assetId === 'harbour'))
})

test('restoring the only pause disables inapplicable fades and named transitions without changing manual edits', () => {
  const ops = pending(cut, fade, effect('transition'))
  const manual = { ...motion, value: 1.29 }
  const restored = correctPlan('恢复第一处静音', { ...p, operations: ops })!
  const result = replan({ ...p, operations: [...restored.operations, manual] })
  assert.deepEqual(
    result.operations.map((o) => o.status),
    ['disabled', 'disabled', 'disabled', 'pending'],
  )
  assert.equal(result.operations.at(-1), manual)
  assert.equal(result.changed, 2)
  assert.match(result.messages.join(''), /过黑转场/)
  assert.match(result.messages.join(''), /交叠转场/)
})

test('music selection survives replacement and ducking requires an earlier audible music bed', () => {
  const intro = { ...cut, start: 0, end: 2 }
  const corrected = correctPlan('配乐换成舒缓的', {
    ...p,
    operations: pending(intro, music, effect('duck')),
  })!
  const result = replan({ ...p, operations: corrected.operations })
  assert.deepEqual(
    result.operations.slice(1).map((o) => [o.id, o.start, o.end]),
    [
      ['track', 2, 12],
      ['duck', 2, 12],
    ],
  )
  assert.equal(result.operations[1].value, 0.32)
  assert.equal(result.operations[1].assetId, 'calm')
  const recording: Operation = { ...music, id: 'voice', detached: true, status: 'applied' }
  const manual = { ...music, assetId: 'calm' }
  const skipped = replan({ ...p, operations: [recording, ...pending(effect('duck')), manual] })
  assert.equal(skipped.operations[0], recording)
  assert.equal(skipped.operations[1].status, 'disabled')
  assert.equal(skipped.operations[2], manual)
  assert.match(skipped.messages.join(''), /背景音乐/)
  assert.throws(
    () => replan({ ...p, operations: [...pending(music), { ...manual, id: 'second' }] }),
    /配乐.*冲突/,
  )
})

test('a named transition keeps its style and duration while following a retained source range', () => {
  const transition = {
    ...effect('transition'),
    params: { style: 'wipeleft', duration: 0.5 },
    prompt: '向左擦除转场时长0.5秒',
  }
  const draft = { ...p, operations: pending({ ...cut, start: 0, end: 2 }, split(6), transition) }
  const result = replan(draft)
  assert.equal(result.operations.at(-1)?.start, 2)
  assert.equal(apply(result.operations).transitions?.[0].duration, 0.5)
  assert.equal(apply(result.operations).transitions?.[0].style, 'wipeleft')
  const scoped = { ...transition, end: 4, prompt: '前4秒加入溶解转场' }
  const scope = replan({ ...p, operations: pending(split(6), scoped) })
  assert.equal(scope.operations[1].status, 'disabled')
  const fixed: Operation = { ...transition, id: 'manual', status: 'applied' }
  assert.throws(() => replan({ ...p, operations: [fixed, ...pending(split(6), transition)] }), /覆盖已有转场/)
})

test('a cancelled, removed or hand-adjusted member cannot be silently recreated by its siblings', () => {
  const splits = [split(3), split(6), split(9)]
  const edited = { ...p, operations: splits.map((o) => ({ ...o, status: 'applied' as const })) }
  const [a, b, c] = pending(...finishingOps(edited, compile(edited), 'fade', '过黑转场'))
  const assistant = { turns: [{ id: 'turn', ids: [a.id, b.id, c.id], prompt: '过黑转场', reply: '已规划' }] }
  for (const middle of [
    [],
    [{ ...b, status: 'disabled' as const }],
    [{ ...b, autoPlan: undefined, start: 5.95, end: 6.05 }],
  ]) {
    const operations = [...splits, a, ...middle, c]
    assert.deepEqual(replan({ ...p, assistant, operations }), { operations, changed: 0, messages: [] })
  }
  const cancelled = { ...a, status: 'disabled' as const }
  const other = markPlan([{ ...c, autoPlan: undefined }], 'other')
  const distinct = [...splits, cancelled, b, ...other]
  assert.deepEqual(replan({ ...p, operations: distinct }).operations, distinct)
})

test('full cuts and conflicts with independent layers stop the plan without changing the project', () => {
  assert.throws(
    () => replan({ ...p, operations: pending({ ...cut, start: 0, end: 12 }, motion) }),
    /保留画面/,
  )
  const layer = { ...overlay, layer: { track: 1, x: 50, y: 50, opacity: 100, rotation: 0, scale: 50 } }
  const draft = { ...p, operations: [...pending(motion), layer, { ...layer, id: 'second' }] }
  const saved = structuredClone(draft)
  assert.throws(() => replan(draft), /已有画面/)
  assert.deepEqual(draft, saved)
})
