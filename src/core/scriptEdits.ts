import { editFps } from './editClock'
import { rematchTranslations } from './subtitleLibrary'
import { compile, outputSpan } from './timeline'
import { captionOps, transcriptCuts, validateTranscript } from './transcript'
import type { Cue, Operation, Project } from './types'

// Replace generated captions only. Manual overlays, music and prior cuts stay intact.
export function withTranscript(
  p: Project,
  cues: Cue[],
): Pick<Project, 'operations' | 'transcript' | 'subtitleLibrary'> {
  if (!cues.length) throw Error('没有找到有效语句')
  validateTranscript(cues, compile(p).sourceDuration)
  const manual = p.operations.filter((o) => o.kind !== 'caption' || !o.cueId)
  return { ...rematchTranslations(p, cues), operations: [...manual, ...captionOps(cues)] }
}
export function selectLines(p: Project, lines: Cue[], keep: boolean): Operation[] {
  const t = compile(p)
  const visible = lines
    .filter((c) => outputSpan(t, c.start, c.end).duration > 0.001)
    .sort((a, b) => a.start - b.start)
  if (!visible.length) throw Error('请先选择仍在成片中的语句')
  const cuts: Operation[] = []
  if (keep) {
    let edge = 0
    const outside = (a: number, b: number) => {
      if (outputSpan(t, a, b).duration > 0.001)
        cuts.push({
          id: crypto.randomUUID(),
          kind: 'cut',
          status: 'applied',
          start: a,
          end: b,
          prompt: '只保留选中语句',
        })
    }
    for (const cue of visible) {
      outside(edge, cue.start)
      edge = Math.max(edge, cue.end)
    }
    outside(edge, t.sourceDuration)
  } else cuts.push(...transcriptCuts(visible, '删除选中语句'))
  if (!cuts.length) throw Error('成片已只包含选中的语句')
  if (compile({ ...p, operations: [...p.operations, ...cuts] }).duration < 1 / editFps(t.fps) - 1e-8)
    throw Error('请至少保留一帧画面')
  return cuts
}
