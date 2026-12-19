import { locateWords } from './wordTiming'
import type { Project, Cue, Operation } from './types'
import { compile, outputSpan, validateOutputCuts } from './timeline'
import { editFps } from './editClock'

export function wordRange(cue: Cue, first: number, last: number) {
  const pieces = cue.words && locateWords(cue.text, cue.words)
  if (!pieces || !pieces[first] || !pieces[last] || last < first)
    throw Error('此句没有完整字词时间，请用整句剪辑')
  const before = pieces[first - 1]
  const after = pieces[last + 1]
  return {
    from: before ? pieces[first].from : 0,
    until: after ? after.from : cue.text.length,
    min: cue.start + (before?.end ?? 0),
    max: after ? cue.start + after.start : cue.end,
    start: cue.start + pieces[first].start,
    end: cue.start + pieces[last].end,
  }
}

export function cutWords(p: Project, cue: Cue, first: number, last: number, start: number, end: number) {
  if (!p.transcript?.includes(cue)) throw Error('逐字稿已变化，请重新选择')
  const span = wordRange(cue, first, last)
  if (first === 0 && last === cue.words!.length - 1) throw Error('移除整句请勾选语句并点击「删除所选」')
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < span.min - 1e-8 ||
    end > span.max + 1e-8 ||
    end - start < 0.015 ||
    start >= span.end ||
    end <= span.start
  )
    throw Error('请将删除范围保持在相邻字词之间')
  if (p.transcript.some((c) => c !== cue && c.start < end && c.end > start))
    throw Error('选区有其他语句重叠，请先核对时间')
  if (
    p.operations.some(
      (o) => o.kind === 'cut' && o.status === 'applied' && o.start < end - 1e-8 && o.end > start + 1e-8,
    )
  )
    throw Error('选区含已删除的语音，请重新选择')
  const op: Operation = {
    id: crypto.randomUUID(),
    cueId: cue.id,
    kind: 'cut',
    start,
    end,
    status: 'applied',
    wordCut: { text: cue.text, from: span.from, until: span.until },
    prompt: '删除字词 · ' + cue.text.slice(span.from, span.until).trim(),
  }
  const t = compile(p)
  validateOutputCuts(p, t, [{ ...outputSpan(t, start, end), op }])
  const operations = [...p.operations, op]
  const after = compile({ ...p, operations })
  if (after.duration < 1 / editFps(t.fps) - 1e-8) throw Error('请至少保留一帧画面')
  return operations
}
