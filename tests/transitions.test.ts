import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaults } from '../src/core/effects'
import { selectLines } from '../src/core/scriptEdits'
import {
  clipAt,
  compile,
  outputSpan,
  toOutput,
  toSource,
  validate,
  validateOutputCuts,
} from '../src/core/timeline'
import { suggestHighlights } from '../src/core/transcript'
import { transitionStyles } from '../src/core/transitions'
import type { Asset, Operation, Project, Timeline } from '../src/core/types'
import { binary, probe, render } from '../src/desktop/media'
import { joinClips } from '../src/desktop/transitions'

const op = (
  kind: Operation['kind'],
  start: number,
  end: number,
  opts: Partial<Operation> = {},
): Operation => ({
  id: crypto.randomUUID(),
  kind,
  start,
  end,
  status: 'applied',
  ...opts,
})
const transition = (start: number, end: number, style = 'fade', duration = 0.4) =>
  op('effect', start, end, { effect: 'transition', params: { style, duration } })
const project = (lengths: number[], ...operations: Operation[]): Project => {
  const assets: Asset[] = lengths.map((duration, i) => ({
    id: String(i),
    name: '片段',
    kind: 'video',
    width: 160,
    height: 90,
    hasAudio: true,
    fps: 30,
    duration,
    path: '',
    url: '',
  }))
  return {
    version: 1,
    name: '转场',
    revision: 1,
    ratio: 'original',
    operations,
    assets,
    sequence: assets.map((a) => a.id),
  }
}
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`)

function selection(t: Timeline, start: number, end: number) {
  return { start, end, op: op('cut', toSource(t, start), toSource(t, end, 'left'), { status: 'pending' }) }
}

test('dragging across a dissolve cannot silently remove extra footage or alter adjacent overlaps', () => {
  const p = project([3, 3], transition(0, 6))
  const t = compile(p)
  const narrow = selection(t, 2.75, 2.85)
  close(narrow.op.end - narrow.op.start, 0.5)
  assert.throws(() => validateOutputCuts(p, t, [narrow]), /交叠转场/)
  // The new join and the old one both shrink to 0.2s, hiding the error
  // from a duration-only check.
  const changed = selection(t, 2.2, 2.6)
  const result = compile({ ...p, operations: [...p.operations, { ...changed.op, status: 'applied' }] })
  close(t.duration - result.duration, 0.4)
  assert.equal(result.transitions?.length, 2)
  assert.throws(() => validateOutputCuts(p, t, [changed]), /交叠转场/)
  assert.equal(narrow.op.status, 'pending')
  assert.equal(p.operations.length, 1)
})

test('safe retimed trims, overlapping requests and complete removal of a local transition remain possible', () => {
  const p = project([3, 3], op('speed', 0, 1, { value: 2 }), transition(2.9, 3.25))
  const t = compile(p)
  const trims = [selection(t, 0, 0.2), selection(t, 0.1, 0.35), selection(t, 4.7, t.duration)]
  assert.doesNotThrow(() => validateOutputCuts(p, t, trims))
  const through = selection(t, 2, 2.6)
  assert.doesNotThrow(() => validateOutputCuts(p, t, [through]))
  const result = compile({ ...p, operations: [...p.operations, { ...through.op, status: 'applied' }] })
  close(t.duration - result.duration, 0.6)
  assert.equal(result.transitions, undefined)
})

test('new joins are checked even before the first transition and before a later cut can hide one', () => {
  const p = project([6], transition(0, 6))
  const t = compile(p)
  assert.equal(t.transitions, undefined)
  const middle = selection(t, 1, 1.3)
  const prefix = selection(t, 0, 1.3)
  assert.throws(() => validateOutputCuts(p, t, [middle, prefix]), /交叠转场/)
  assert.doesNotThrow(() => validateOutputCuts(p, t, [prefix, middle]))
  p.operations[0].status = 'disabled'
  assert.doesNotThrow(() => validateOutputCuts(p, compile(p), [middle]))
})

test('only real cuts, splits and asset boundaries receive transitions, including repeated assets', () => {
  const p = project(
    [5],
    op('split', 2, 2),
    op('cut', 3, 4),
    op('speed', 2, 3, { value: 2 }),
    op('volume', 1.9, 2.1, { value: 0.5 }),
    op('zoom', 4.1, 4.2, { value: 1.05 }),
    op('motion', 5.1, 6, { value: 1.15 }),
    transition(0, 10, 'fade', 0.31),
    transition(4, 5, 'wipeleft', 0.4),
    { ...transition(0, 10, 'radial'), status: 'pending' },
    { ...transition(0, 10, 'slideleft'), status: 'disabled' },
  )
  p.sequence.push('0')
  const original = structuredClone(p)
  const t = compile(p)
  assert.deepEqual(p, original)
  assert.deepEqual(
    t.transitions?.map((x) => [t.clips[x.index].sourceStart, x.style, x.duration]),
    [
      [2, 'fade', 7 / 30],
      [4, 'wipeleft', 7 / 30],
      [5, 'fade', 9 / 30],
    ],
  )
  close(t.duration, 8.5 - 23 / 30)
  for (const x of t.transitions!) {
    close(t.clips[x.index].start, x.start)
    close(t.clips[x.index - 1].end, x.end)
    close(x.end - x.start, x.duration)
  }
  assert.equal(t.effects, undefined)
  for (let i = 0; i < t.duration; i += 0.005) {
    const c = t.clips[clipAt(t, i)]
    assert.ok(c.start <= i + 1e-8 && c.end >= i - 1e-8)
    close(toOutput(t, toSource(t, i)), i)
  }
})

test('overlap clocks keep both sources, switch focus at the midpoint and never restore cut-away cues', () => {
  const t = compile(
    project(
      [4],
      op('cut', 1, 2),
      op('speed', 2, 4, { value: 2 }),
      op('volume', 0.95, 2.04, { value: 0.8 }),
      transition(0, 4),
      op('caption', 0.5, 1, { text: '出' }),
      op('caption', 2, 3, { text: '入' }),
      op('caption', 1, 2, { text: '已删除' }),
      op('caption', 0.95, 2.04, { text: '跨界' }),
    ),
  )
  close(t.duration, 1.6)
  close(toOutput(t, 1, 'left'), 1)
  close(toOutput(t, 2), 0.6)
  close(toSource(t, 0.8, 'left'), 0.8)
  close(toSource(t, 0.8), 2.4)
  close(toSource(t, 1), 2.8)
  close(outputSpan(t, 1, 2).duration, 0)
  close(outputSpan(t, 0.95, 2.04).duration, 0.4)
  close(outputSpan(t, 2, 2.04).duration, 0.02)
  close(outputSpan(t, 1.5, 2.04).duration, 0.02)
  assert.deepEqual(
    t.captions.map((c) => [c.text, c.start, c.end]),
    [
      ['出', 0.5, 1],
      ['入', 0.6, 1.1],
      ['跨界', 0.6, 1],
    ],
  )
})

test('a sentence ending at an overlapping join remains selectable on its outgoing shot', () => {
  const cue = { id: 'out', start: 2.8, end: 3, text: '关键步骤' }
  const p = project([3, 3], transition(0, 6), op('caption', cue.start, cue.end, { text: cue.text }))
  const t = compile(p)
  const span = outputSpan(t, cue.start, cue.end)
  close(span.duration, 0.2)
  close(span.start, t.captions[0].start)
  close(span.end, t.captions[0].end)
  close(outputSpan(t, 3, 3).duration, 0)
  close(outputSpan(t, 3.1, 2.9).duration, 0)
  assert.deepEqual(suggestHighlights([cue], t, 0.2), [cue])
  assert.deepEqual(suggestHighlights([cue], t, 0.1), [])
  const remove = selectLines(p, [cue], false)
  assert.deepEqual(
    remove.map((c) => [c.start, c.end]),
    [[2.8, 3]],
  )
  const keep = selectLines(p, [cue], true)
  close(compile({ ...p, operations: [...p.operations, ...keep] }).duration, 0.2)
  const rest = selectLines(
    p,
    [
      { ...cue, start: 0, end: 2.8 },
      { ...cue, start: 3, end: 6 },
    ],
    true,
  )
  assert.deepEqual(
    rest.map((c) => [c.start, c.end]),
    [[2.8, 3]],
  )
})

test('short shots limit overlap, omit sub-two-frame blends and preserve hard joins', () => {
  const t = compile(project([1, 0.2, 1, 0.1, 1], transition(0, 3.3, 'radial', 2)))
  assert.deepEqual(
    t.transitions?.map((x) => [x.index, x.duration]),
    [
      [1, 0.1],
      [2, 0.1],
    ],
  )
  close(t.transitions![0].end, t.transitions![1].start)
  close(t.duration, 3.1)
  const hard = compile(project([1, 1], transition(0, 1)))
  assert.equal(hard.transitions, undefined)
  const graph: string[] = []
  joinClips(graph, ['[v0]', '[v1]'], ['[a0]', '[a1]'], hard)
  assert.match(graph[0], /concat=n=2.*\[picture\]$/)
  assert.match(graph[1], /concat=n=2.*\[sound\]$/)
  assert.equal(clipAt(compile(project([])), 0), -1)
})

test('independent effects use edited time, respect source offsets and apply whole-mix effects after cuts', () => {
  const p = project(
    [5, 2],
    op('cut', 1, 2),
    transition(0, 5),
    op('effect', 2, 5, { effect: 'pip', assetId: '1', params: { ...defaults('pip'), offset: 1.5 } }),
    op('effect', 1, 2, { effect: 'color', params: defaults('color') }),
    op('effect', 1, 2, { effect: 'loudness', params: defaults('loudness') }),
    op('effect', 2, 3, { effect: 'duck', params: defaults('duck') }),
  )
  p.sequence = ['0']
  const t = compile(p)
  assert.equal(t.clips.length, 2)
  assert.deepEqual(
    t.effects?.map((x) => [x.effect, x.start, x.end]),
    [
      ['pip', 0.6, 1.1],
      ['loudness', 0, 3.6],
      ['duck', 0, 3.6],
    ],
  )
  for (const style of ['none', 'constructor', 'fade;null'])
    assert.throws(() => validate(transition(0, 5, style), p))
  assert.throws(() => validate(transition(0, 5, 'fade', NaN), p))
  assert.throws(() => validate(op('caption', 1, 2, { id: '@cutflow:graphics/0', text: '冲突' }), p))
})

const ff = (...args: string[]) =>
  execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args], { maxBuffer: 8 * 1024 ** 2 })

test('all 15 xfade styles render in sequence with crossfaded audio and exact frame count', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-transitions-'))
  context.after(() => rm(dir, { recursive: true, force: true }))
  const a = join(dir, '深色.mp4'),
    b = join(dir, '浅色.mp4'),
    out = join(dir, '成片.mp4')
  const video = (color: string) => ['-f', 'lavfi', '-i', `color=${color}:s=160x90:r=30:d=1`]
  ff(...video('0x333333'), '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=1', '-c:v', 'libx264', '-c:a', 'aac', a)
  ff(...video('0xcccccc'), '-c:v', 'libx264', b)
  const styles = Object.keys(transitionStyles)
  assert.equal(styles.length, 15)
  const p = project([], ...styles.map((s, i) => transition(i + 1, i + 2, s, 0.33)))
  p.assets = [await probe(a), await probe(b)]
  p.sequence = Array.from({ length: styles.length + 1 }, (_, i) => p.assets[i % 2].id)
  // Automatic boundaries inside the overlap, one too short for a video frame.
  p.operations.push(op('volume', 0.982, 0.983, { value: 0.75 }), op('zoom', 1.02, 1.25, { value: 1.05 }))
  const t = compile(p)
  assert.equal(t.transitions?.length, 15)
  close(t.duration, 11)
  await render(p, t, out, { width: 160, height: 90 }, {}, () => {}, AbortSignal.timeout(30_000))
  const pixels = ff('-i', out, '-vf', 'scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-')
  assert.equal(pixels.length, 330)
  for (const x of t.transitions!) {
    const first = Math.round(x.start * 30),
      after = Math.round(x.end * 30)
    const left = pixels[first - 1],
      right = pixels[after]
    assert.ok(Math.abs(left - right) > 130, x.style)
    assert.ok(
      pixels.subarray(first, after).some((v) => Math.abs(v - left) > 12 && Math.abs(v - right) > 12),
      x.style,
    )
  }
  const audio = ff('-i', out, '-ac', '1', '-ar', '48000', '-f', 's16le', '-')
  const amplitude = (time: number) => {
    let total = 0
    for (let i = 0; i < 960; i++)
      total += Math.abs(audio.readInt16LE(2 * (Math.round(time * 48000) - 480 + i)))
    return total / 960
  }
  const loud = amplitude(0.5)
  assert.ok(loud > 100)
  for (const x of t.transitions!) {
    const ratio = amplitude((x.start + x.end) / 2) / loud
    assert.ok(ratio > 0.35 && ratio < 0.65, `${x.style} audio ${ratio}`)
  }
  // Fractional overlap lengths must use neighboring absolute frame boundaries.
  for (const label of [25, 59.94]) {
    const fps = label === 25 ? 25 : 60000 / 1001
    await render(p, t, out, { width: 160, height: 90 }, {}, () => {}, AbortSignal.timeout(30000), {
      encoding: { fps: label, quality: 'standard', codec: 'h264' },
    })
    const frames = ff(
      '-i',
      out,
      '-vf',
      'scale=1:1',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-',
    )
    assert.equal(frames.length, Math.round(11 * fps))
    for (const x of t.transitions!) {
      const left = frames[Math.round(x.start * fps) - 1],
        right = frames[Math.round(x.end * fps)]
      assert.ok(Math.abs(left - right) > 130, x.style + ' ' + label)
    }
  }
})
