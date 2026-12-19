import type { Entry } from './history'
import { sourceSpans } from './sequence'
import { clipAt, compile, toOutput, toSource } from './timeline'
import type { Project, Timeline } from './types'

const historyLimit = 80

export type EditorHistory = {
  history: Entry[]
  future: Entry[]
  // This counter never rewinds on undo. A new branch must have fresh revisions.
  revision: number
  // Only the active snapshot keeps its compiled timeline.
  edited: Timeline
}

// Locks, conversation and pending analysis belong to the document, not its undo rows.
function editOnly({ assistant, trackLocks, ...edit }: Project): Project {
  return edit
}

export function openHistory(file: Project, action: string, previous: Entry[] = []): EditorHistory {
  const project = editOnly(file)
  return {
    history: [...previous.slice(1 - historyLimit), { project, action }],
    future: [],
    revision: project.revision,
    edited: compile(project),
  }
}

export function appendEdit(state: EditorHistory, change: Partial<Project>, action: string): EditorHistory {
  const current = state.history.at(-1)!.project
  return openHistory({ ...current, ...change, revision: state.revision + 1 }, action, state.history)
}

export function restoreEdit(state: EditorHistory, index: number): EditorHistory | undefined {
  const { history, future } = state
  const redo = index === history.length
  const row = redo ? future[0] : history[index]
  if (!row) return
  return {
    history: redo ? [...history, row] : history.slice(0, index + 1),
    future: redo ? future.slice(1) : [...history.slice(index + 1), ...future],
    revision: state.revision,
    edited: compile(row.project),
  }
}

// A source timestamp refers to the concatenated sequence. If it was reordered,
// follow the underlying file and local frame instead. For duplicate occurrences
// prefer the nearest matching position on the uncut sequence.
export function remapPlayhead(previous: Project, from: Timeline, time: number, next: Project, to: Timeline) {
  const source = toSource(from, time)
  if (previous.sequence === next.sequence && previous.ranges === next.ranges) return toOutput(to, source)
  const clip = from.clips[clipAt(from, time)]
  if (!clip) return 0
  const local = clip.in + (source - clip.sourceStart)
  const end = time >= from.duration
  let nearest: number | undefined
  for (const span of sourceSpans(next)) {
    if (span.asset.id !== clip.assetId) continue
    // At an internal split the right hand side owns the first frame. At
    // the end of playback the outgoing shot owns the final boundary.
    if (end ? local <= span.in || local > span.out + 1e-8 : local < span.in - 1e-8 || local >= span.out)
      continue
    const position = span.start + (local - span.in)
    if (nearest === undefined || Math.abs(position - source) < Math.abs(nearest - source)) nearest = position
  }
  if (nearest === undefined) return toOutput(to, source)
  return toOutput(to, nearest, end ? 'left' : 'right')
}
