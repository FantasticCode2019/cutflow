import type { Cue, Operation, Project } from './types'
import { isTranscriptionScope, type TranscriptionScope } from './transcriptionScope'
import { parseBrief, type Brief } from './roughCut'

export type Turn = { id: string; prompt: string; reply: string; ids: string[] }
type Script = { kind: 'script'; language: 'zh' | 'en' | 'auto'; range?: TranscriptionScope }
type Silence = { kind: 'silence'; prompt: string }
export type Analysis =
  | Script
  | Silence
  | {
      kind: 'brief'
      brief: Brief
      sequence: string[]
      ranges: Project['ranges']
      cues?: Cue[]
    }
export type AssistantSession = {
  turns: Turn[]
  task?: Script | Silence | { kind: 'brief'; prompt: string; musicMood?: string; omitTransitions?: boolean }
}
const maxTurns = 40,
  maxText = 2000,
  maxIds = 3000
const validId = (id: unknown): id is string => typeof id === 'string' && !!id.trim() && id.length <= 128
const validText = (text: unknown): text is string =>
  typeof text === 'string' && !!text.trim() && text.length <= maxText
const limit = 256 * 1024

// A group must remain addressable as a whole. Never let a clipped ID list
// turn a later "undo that" into an edit of only part of a batch.
export function addTurn(
  turns: Turn[],
  prompt: string,
  reply: string,
  ids: string[],
  id: string = crypto.randomUUID(),
) {
  const turn: Turn = {
    id,
    prompt: prompt.trim().slice(0, maxText),
    reply: reply.trim().slice(0, maxText),
    ids: ids.length <= maxIds && ids.every(validId) ? [...new Set(ids)] : [],
  }
  if (JSON.stringify(turn).length > limit) turn.ids = []
  return boundTurns([...turns.slice(1 - maxTurns), turn])
}
function boundTurns(next: Turn[]) {
  let size = 2
  for (let i = next.length - 1; i >= 0; i--) {
    size += JSON.stringify(next[i]).length + 1
    if (size > limit) return next.slice(i + 1)
  }
  return next
}

export function reconcileTurns(turns: Turn[], operations: Operation[]) {
  const grouped = new Map<string, string[]>()
  for (const op of operations) {
    const id = op.autoPlan?.id
    if (!id) continue
    if (!grouped.has(id)) grouped.set(id, [])
    grouped.get(id)!.push(op.id)
  }
  return boundTurns(
    turns.map((turn) => {
      const group = grouped.get(turn.id)
      if (!group || !turn.ids.length) return turn
      // Missing IDs record intentional deletions. Do not regenerate those slots.
      const ids = [...new Set([...turn.ids, ...group])]
      if (ids.length === turn.ids.length) return turn
      const updated = { ...turn, ids: ids.length <= maxIds ? ids : [] }
      if (JSON.stringify(updated).length > limit) updated.ids = []
      return updated
    }),
  )
}

// Never persist partial speech, raw recording data or generated operations
// inside a checkpoint. Recreate the plan against the newly opened edit.
export function sessionFor(turns: Turn[], analysis?: Analysis): AssistantSession | undefined {
  if (!turns.length && !analysis) return
  const task =
    analysis?.kind === 'brief'
      ? {
          kind: 'brief' as const,
          prompt: analysis.brief.prompt,
          omitTransitions: analysis.brief.omitTransitions,
          musicMood: analysis.brief.musicMood,
        }
      : analysis
  return { turns, task }
}
export function resumeAnalysis(project: Project): Analysis | undefined {
  const task = project.assistant?.task
  if (!task) return
  if (task.kind === 'script')
    return { kind: 'script', language: task.language, ...(task.range && { range: task.range }) }
  if (task.kind === 'silence') return { kind: 'silence', prompt: task.prompt }
  const brief = parseBrief(task.prompt)
  if (!brief) throw Error('无法恢复粗剪任务，请重新输入指令')
  if (task.omitTransitions) brief.omitTransitions = true
  if (task.musicMood) brief.musicMood = task.musicMood
  return { kind: 'brief', brief, sequence: project.sequence, ranges: project.ranges }
}

export const silenceRequest =
  /^(?:请|帮我)?(?:删除|去掉|移除|剪掉)(?:所有|无效)?(?:静音|停顿|静默)(?:片段|部分)?[。！!]*$/

export function validateSession(session: AssistantSession | undefined) {
  if (session === undefined) return
  const invalid = () => {
    throw Error('工程中的剪辑助手记录无效')
  }
  if (
    !session ||
    !Array.isArray(session.turns) ||
    session.turns.length > maxTurns ||
    JSON.stringify(session.turns).length > limit
  )
    return invalid()
  const seen = new Set<string>()
  for (const turn of session.turns) {
    if (
      !turn ||
      !validId(turn.id) ||
      seen.has(turn.id) ||
      !validText(turn.prompt) ||
      !validText(turn.reply) ||
      !Array.isArray(turn.ids) ||
      turn.ids.length > maxIds ||
      !turn.ids.every(validId) ||
      new Set(turn.ids).size !== turn.ids.length
    )
      return invalid()
    seen.add(turn.id)
  }
  const task = session.task
  if (task === undefined) return
  if (
    task?.kind === 'script' &&
    ['zh', 'en', 'auto'].includes(task.language) &&
    (task.range === undefined || isTranscriptionScope(task.range))
  )
    return
  if (task?.kind === 'silence' && validText(task.prompt) && silenceRequest.test(task.prompt)) return
  if (
    task?.kind === 'brief' &&
    validText(task.prompt) &&
    parseBrief(task.prompt) &&
    (task.omitTransitions === undefined || typeof task.omitTransitions === 'boolean') &&
    (task.musicMood === undefined ||
      (typeof task.musicMood === 'string' &&
        /^(轻快|欢快|舒缓|安静|动感|热血|忧伤|史诗)$/.test(task.musicMood)))
  )
    return
  invalid()
}

export function validateAutoPlan(op: Operation) {
  const tag = op.autoPlan
  if (tag === undefined) return
  if (
    !tag ||
    !validId(tag.id) ||
    op.detached ||
    op.layer ||
    (op.kind === 'effect'
      ? !['duck', 'transition'].includes(tag.kind) || tag.kind !== op.effect
      : !['music', 'fade', 'motion', 'overlay'].includes(tag.kind) || tag.kind !== op.kind)
  )
    throw Error('自动剪辑步骤与指令类型不符')
}

// A model may receive recent user prompts only on explicit opt-in. Replies,
// filenames, playback references and operation IDs stay in the desktop app.
export function recentPrompts(turns: Turn[], selected?: string) {
  const index = selected ? turns.findIndex((t) => t.id === selected) : turns.length - 1
  if (index < 0) return []
  return turns.slice(Math.max(0, index - 2), index + 1).map((t) => t.prompt.slice(0, 500))
}
