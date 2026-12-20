import { setClipReframe, validateReframe, type Reframe } from '../core/reframe'
import { gradeRanges, gradeTargets, gradeOperations } from '../core/gradeEdit'
import { gradeIndices, gradeParams } from './grade'
import { trackingEdit } from './tracking'
import { applyMix } from '../core/mixEdit'
import { busNames, defaultChannel, validateMixer, type AudioBus } from '../core/mixer'
import { parseCommands } from '../core/commands'
import { applyCaptionStyle, defaultCaptionStyle, validateCaptionStyle } from '../core/captionStyle'
import { checkProject } from '../core/document'
import { editFps } from '../core/editClock'
import { checkAppliedEffects, defaults, definition } from '../core/effects'
import { changeEdge } from '../core/extendTrim'
import { moveSelection } from '../core/groupEditing'
import { insertClip } from '../core/rearrange'
import { selectLines } from '../core/scriptEdits'
import { outputSpan, toSource, validateOutputCuts } from '../core/timeline'
import { checkTrackLocks } from '../core/trackLocks'
import type { Asset, OpKind, Operation, Project, Timeline } from '../core/types'
import { cutWords, wordRange } from '../core/wordCuts'
import { invalid, object, text } from './io'

const epsilon = 1e-8
const options: Record<OpKind, string[]> = {
  cut: [],
  split: [],
  fade: [],
  speed: ['value'],
  volume: ['value'],
  motion: ['value'],
  reframe: [], // Addressed by visible clip, not a global time range.
  zoom: ['value'],
  caption: ['text', 'emphasis', 'captionStyle'],
  music: ['assetId', 'mediaOffset', 'value'],
  overlay: ['assetId', 'mediaOffset', 'layer'],
  effect: ['effect', 'params', 'assetId', 'text'],
}

export function resolveAsset(p: Project, ref: unknown): Asset {
  const name = text(ref, 'assetId')
  const asset = p.assets.find((a) => a.id === name)
  if (asset) return asset
  if (/^@[1-9]\d*$/.test(name)) return p.assets[Number(name.slice(1)) - 1] ?? invalid('找不到素材 ' + name)
  const matches = p.assets.filter((a) => a.name === name)
  if (!matches.length) invalid('找不到素材 ' + name)
  if (matches.length > 1) invalid('多份素材同名，请用素材 ID 或 @序号指定 ' + name)
  return matches[0]
}

type Step = Record<string, unknown>
function styleCaption(op: Operation, value: unknown) {
  const changes = object(value, 'captionStyle')
  if (!Object.keys(changes).length) invalid('请至少指定一项字幕样式')
  const style = { ...(op.captionStyle ?? defaultCaptionStyle(op.emphasis)), ...changes }
  validateCaptionStyle(style)
  op.captionStyle = style
}

function seconds(value: unknown, label: string, maximum: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > maximum + epsilon)
    invalid(label + ' 需要 0 至 ' + maximum + ' 范围内的秒数')
  return Math.min(value, maximum)
}

function operation(p: Project, t: Timeline, step: Step) {
  const kind = step.kind as OpKind
  if (!Object.hasOwn(options, kind)) invalid('不支持的剪辑操作 ' + kind)
  object(step, kind, ['kind', 'start', 'end', 'clock', 'id', ...options[kind]])
  if (step.clock !== undefined && step.clock !== 'source' && step.clock !== 'output')
    invalid('clock 仅支持 source 或 output')
  const output = step.clock === 'output'
  const duration = output ? t.duration : t.sourceDuration
  const start = seconds(step.start, 'start', duration)
  const end = kind === 'split' && step.end === undefined ? start : seconds(step.end, 'end', duration)
  if (kind === 'split' ? start !== end : end <= start)
    invalid(kind === 'split' ? '分割点的 start 和 end 应相同' : '结束时间必须晚于开始时间')
  const id = step.id === undefined ? crypto.randomUUID() : text(step.id, 'id')
  const op: Operation = { id, kind, start, end, status: 'applied' }
  // A step on the output clock refers to the timeline after all prior
  // steps. Keep stored anchors on the original sequence, including at cuts.
  if (output) {
    op.start = toSource(t, start)
    op.end = kind === 'split' ? op.start : toSource(t, end, 'left')
    if (kind === 'cut') validateOutputCuts(p, t, [{ start, end, op }])
    else if (kind !== 'split') {
      const span = outputSpan(t, op.start, op.end)
      if (Math.abs(span.start - start) > epsilon || Math.abs(span.end - end) > epsilon)
        invalid('成片选区与交叠转场冲突，请调整边界')
    }
  }
  // Copy only user-editable fields. The core validators own the ranges,
  // parameter types, cross-track constraints and allowed effect values.
  if (step.value !== undefined) op.value = step.value as number
  if (step.emphasis !== undefined) op.emphasis = step.emphasis as boolean
  if (step.captionStyle !== undefined) styleCaption(op, step.captionStyle)
  if (step.mediaOffset !== undefined) op.mediaOffset = step.mediaOffset as number
  if (step.text !== undefined) op.text = text(step.text, 'text')
  if (step.assetId !== undefined) op.assetId = resolveAsset(p, step.assetId).id
  if (kind === 'effect') {
    op.effect = text(step.effect, 'effect')
    const def = definition(op.effect)
    if (!def.text && op.text !== undefined) invalid('此效果不支持 text')
    if (def.whole && (start !== 0 || Math.abs(end - duration) > epsilon))
      invalid(def.title + ' 只能作用于全片')
    const params = step.params === undefined ? {} : object(step.params, 'params')
    if (op.effect === 'grade') gradeParams(params)
    op.params = defaults(op.effect)
    for (const [key, value] of Object.entries(params)) {
      if (
        (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') ||
        key === '__proto__'
      )
        invalid('无效的效果参数 ' + key)
      op.params[key] = value
    }
  }
  if (step.layer !== undefined) {
    const pose = ['x', 'y', 'scale', 'rotation', 'opacity']
    const layer = object(step.layer, 'layer', ['track', ...pose, 'keys', 'sticker'])
    if (Array.isArray(layer.keys)) {
      for (const key of layer.keys) object(key, '关键帧', [...pose, 'time', 'easing'])
    }
    op.layer = structuredClone(step.layer) as Operation['layer']
  }
  return op
}

function ordinal(value: unknown, label: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    invalid(label + ' 序号从 1 开始')
  return value - 1
}

function frameDelta(t: Timeline, frames: unknown, signed: boolean) {
  if (typeof frames !== 'number' || !Number.isSafeInteger(frames) || frames === 0 || (!signed && frames < 0))
    invalid(signed ? 'frames 需要非零整数' : 'frames 需要正整数')
  return frames / editFps(t.fps)
}

function selection(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length)
    invalid(label + ' 需要非空且不重复的编号数组')
  return value
}

function applyStep(p: Project, t: Timeline, value: unknown): { project: Project; added?: Operation[] } {
  const step = object(value, '剪辑操作')
  const kind = text(step.kind, 'kind')
  const modified = (operations: Operation[], added?: Operation[]) => ({
    project: { ...p, operations },
    added,
  })
  switch (kind) {
    case 'grade': {
      object(step, kind, ['kind', 'clips', 'params'])
      const targets = gradeTargets(p, t, gradeRanges(t, gradeIndices(t, step.clips)))
      const value = step.params === null ? null : gradeParams(step.params)
      if (!value && !targets.some((a) => a.existing)) invalid('所选片段没有可移除的专业调色')
      return modified(gradeOperations(p, targets, value && targets.map(() => value)))
    }
    case 'tracking':
      return { project: trackingEdit(p, t, step) }
    case 'reframe': {
      object(step, kind, ['kind', 'clip', 'frame', 'portrait'])
      const clip = t.clips[ordinal(step.clip, 'clip')]
      if (!clip) invalid('找不到需要构图的片段')
      if (step.portrait !== undefined && typeof step.portrait !== 'boolean') invalid('portrait 应为布尔值')
      if (step.frame !== null) validateReframe(step.frame as Reframe)
      const operations = setClipReframe(p, clip, step.frame === null ? undefined : (step.frame as Reframe))
      return { project: { ...p, operations, ratio: step.portrait === true ? '9:16' : p.ratio } }
    }
    case 'mixer': {
      object(step, kind, ['kind', 'bus', 'gain', 'muted', 'solo', 'keys'])
      const key = text(step.bus, 'bus')
      if (!Object.hasOwn(busNames, key)) invalid('bus 仅支持 sound、recording 或 music')
      const bus = key as AudioBus
      const { kind: _, bus: __, ...fields } = step
      if (!Object.keys(fields).length) invalid('请设置 gain、muted、solo 或 keys')
      const mixer: unknown = { ...p.mixer, [bus]: { ...(p.mixer?.[bus] ?? defaultChannel()), ...fields } }
      validateMixer(mixer)
      return { project: applyMix(p, mixer, {}) }
    }
    case 'audio-shift': {
      object(step, kind, ['kind', 'id', 'seconds'])
      if (typeof step.seconds !== 'number') invalid('请提供分离音频偏移秒数')
      return { project: applyMix(p, p.mixer, { [text(step.id, 'id')]: step.seconds }) }
    }
    case 'caption-style': {
      object(step, kind, ['kind', 'id', 'scope', 'captionStyle'])
      const id = text(step.id, 'id')
      const match = p.operations.find((op) => op.id === id && op.kind === 'caption')
      if (!match) invalid('找不到字幕 ' + id)
      const scope = step.scope === undefined ? 'single' : step.scope
      if (scope !== 'single' && scope !== 'speaker' && scope !== 'all')
        invalid('scope 仅支持 single、speaker 或 all')
      const edit = { ...match }
      if (step.captionStyle === null) delete edit.captionStyle
      else styleCaption(edit, step.captionStyle)
      return modified(applyCaptionStyle(p, edit, scope))
    }
    case 'insert': {
      const at = step.at !== undefined
      object(step, kind, ['kind', 'assetId', at ? 'at' : 'before'])
      const target = at
        ? { time: seconds(step.at, 'at', t.duration) }
        : { before: ordinal(step.before, 'before') }
      return insertClip(p, resolveAsset(p, step.assetId).id, target)
    }
    case 'move': {
      const main = step.clips !== undefined
      object(step, kind, main ? ['kind', 'clips', 'before', 'ids'] : ['kind', 'ids', 'frames'])
      const clips = main ? selection(step.clips, 'clips').map((n) => ordinal(n, 'clip')) : []
      const ids = main && step.ids === undefined ? [] : selection(step.ids, 'ids').map((v) => text(v, 'id'))
      const move = main
        ? { before: ordinal(step.before, 'before') }
        : { seconds: frameDelta(t, step.frames, true) }
      return moveSelection(p, { clips, ids }, move) ?? invalid('移动后片段顺序没有变化')
    }
    case 'trim':
    case 'extend':
    case 'roll': {
      object(step, kind, ['kind', 'clip', 'edge', 'frames'])
      const index = ordinal(step.clip, 'clip')
      const edge = step.edge
      const clip = t.clips[index]
      if (!clip) invalid('找不到片段 ' + step.clip)
      if (edge !== 'start' && edge !== 'end') invalid('edge 仅支持 start 或 end')
      const delta = frameDelta(t, step.frames, kind === 'roll')
      if (kind !== 'trim')
        return changeEdge(p, {
          index,
          edge,
          delta: kind === 'extend' && edge === 'start' ? -delta : delta,
          roll: kind === 'roll',
        })
      if (clip.end - clip.start - delta < 1 / editFps(t.fps) - epsilon) invalid('片段至少保留一帧')
      const start = edge === 'start' ? clip.start : clip.end - delta
      const end = edge === 'start' ? clip.start + delta : clip.end
      const op = operation(p, t, { kind: 'cut', clock: 'output', start, end })
      return modified([...p.operations, op])
    }
    case 'enable':
    case 'disable':
    case 'remove': {
      object(step, kind, ['kind', 'id'])
      const id = text(step.id, 'id')
      const match = p.operations.find((o) => o.id === id)
      if (!match) invalid('找不到剪辑指令 ' + id)
      if (kind === 'remove') return modified(p.operations.filter((o) => o !== match))
      const op: Operation = { ...match, status: kind === 'enable' ? 'applied' : 'disabled' }
      return modified(
        p.operations.map((o) => (o === match ? op : o)),
        kind === 'enable' ? [op] : undefined,
      )
    }
    case 'cut-lines':
    case 'keep-lines': {
      object(step, kind, ['kind', 'cueIds'])
      const ids = selection(step.cueIds, 'cueIds')
      const cues = new Map(p.transcript?.map((c) => [c.id, c]))
      const lines = ids.map((id) => cues.get(text(id, 'cueId')) ?? invalid('找不到语句 ' + id))
      return modified([...p.operations, ...selectLines(p, lines, kind === 'keep-lines')])
    }
    case 'cut-words': {
      object(step, kind, ['kind', 'cueId', 'first', 'last', 'start', 'end'])
      const cueId = text(step.cueId, 'cueId')
      const cue = p.transcript?.find((c) => c.id === cueId)
      if (!cue) invalid('找不到语句 ' + cueId)
      const first = ordinal(step.first, '字词')
      const last = step.last === undefined ? first : ordinal(step.last, '字词')
      const span = wordRange(cue, first, last)
      const start = step.start === undefined ? span.start : seconds(step.start, 'start', t.sourceDuration)
      const end = step.end === undefined ? span.end : seconds(step.end, 'end', t.sourceDuration)
      return modified(cutWords(p, cue, first, last, start, end))
    }
    case 'command': {
      object(step, kind, ['kind', 'text', 'at'])
      const at = step.at === undefined ? 0 : seconds(step.at, 'at', t.duration)
      const command = text(step.text, 'text')
      if (command.length > 2000) invalid('剪辑指令最多 2000 个字符')
      const added = parseCommands(command, p, at).map((o) => ({
        ...o,
        status: 'applied' as const,
      }))
      return modified([...p.operations, ...added], added)
    }
    default: {
      const op = operation(p, t, step)
      return modified([...p.operations, op], [op])
    }
  }
}

/** No writes, revision updates or history changes until every step succeeds. */
export function editProject(p: Project, steps: unknown): Project {
  if (!Array.isArray(steps) || !steps.length) invalid('请提供非空剪辑步骤数组')
  let current = p
  let timeline = checkProject(current)
  const locks = new Set(p.trackLocks)
  for (const [index, step] of steps.entries()) {
    try {
      const { project: next, added } = applyStep(current, timeline, step)
      // Saved variants are immutable during this edit and were validated above.
      const after = checkProject({ ...next, versions: undefined })
      if (after.duration < 1 / editFps(p.fps) - epsilon) invalid('请至少保留一帧画面')
      if (added) checkAppliedEffects(added, after)
      checkTrackLocks(locks, current, timeline, next, after)
      current = next
      timeline = after
    } catch (error) {
      invalid('第 ' + (index + 1) + ' 步 · ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  return current
}
