import { useEffect, useMemo, useRef, useState } from 'react'
import type { TrackSelection } from '../core/groupEditing'
import { editSnapshot } from '../core/document'
import { remapPlayhead } from '../core/editorHistory'
import { isLayer } from '../core/layerEditing'
import { compile, outputSpan, toOutput, toSource } from '../core/timeline'
import type { Clip, Cue, Operation, Project, Timeline, Variant } from '../core/types'
import { Transport } from './common'
import type { Range } from './Tracks'

export function useEditorPlayback(project: Project, edited: Timeline, pause: () => void) {
  const [clock] = useState(() => new Transport())
  const [original, setOriginal] = useState(false)
  const [candidate, showVariant] = useState<Variant>()
  const [range, mark] = useState<Range>()
  const [selected, select] = useState<Clip>()
  const [group, setGroup] = useState<TrackSelection>()
  const [op, highlight] = useState<Operation>()
  const layer = !original && !candidate && isLayer(op) ? op : undefined
  const displayed = useMemo(
    () => (candidate ? { ...project, ...editSnapshot(candidate) } : project),
    [candidate, project],
  )
  const timeline = useMemo(
    () =>
      candidate
        ? compile(displayed)
        : original
          ? compile({ ...displayed, operations: [], mixer: undefined })
          : edited,
    [candidate, displayed, edited, original],
  )

  function clear() {
    setGroup(undefined)
    mark(undefined)
    select(undefined)
    highlight(undefined)
  }

  function compare(value: boolean) {
    showVariant(undefined)
    setOriginal(value)
  }

  function previewVersion(variant?: Variant) {
    pause()
    clear()
    clock.pause()
    const next = variant ? { ...project, ...editSnapshot(variant) } : project
    clock.tick(remapPlayhead(displayed, timeline, clock.time, next, variant ? compile(next) : edited))
    setOriginal(!!variant)
    showVariant(variant)
  }

  function toggle() {
    if (candidate) return previewVersion()
    pause()
    clear()
    clock.tick(original ? toOutput(edited, clock.time) : toSource(timeline, clock.time))
    compare(!original)
  }

  // Rearrangements explicitly select the edited shot once the preview has
  // subscribed to the new timeline. Ordinary edits just preserve the position.
  const editedPosition = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (editedPosition.current === undefined) return
    const start = editedPosition.current
    editedPosition.current = undefined
    select(edited.clips.find((c) => Math.abs(c.start - start) < 1e-8))
    clock.seek(start)
  }, [edited, clock])

  function selectAfterEdit(time: number) {
    editedPosition.current = time
  }

  function resetPlayback() {
    editedPosition.current = undefined
    clear()
    clock.pause()
    clock.tick(0)
    compare(false)
  }

  function position(next: Project, nextTimeline: Timeline, restoreLayer = false) {
    editedPosition.current = undefined
    clock.tick(remapPlayhead(displayed, timeline, clock.time, next, nextTimeline))
    compare(false)
    clear()
    if (restoreLayer && layer) highlight(next.operations.find((o) => o.id === layer.id && o.layer))
  }

  function seekCue(cue: Cue) {
    pause()
    clear()
    clock.pause()
    const { start, end } = outputSpan(edited, cue.start, cue.end)
    const raw = end - start < 0.001
    if (original !== raw) {
      compare(raw)
      clock.tick(raw ? cue.start : start)
    } else clock.seek(raw ? cue.start : start)
    if (!raw) highlight(project.operations.find((o) => o.cueId === cue.id && o.kind === 'caption'))
  }

  function viewStep(operation: Operation) {
    clock.pause()
    clock.seek(toOutput(timeline, operation.start))
    highlight(operation)
  }

  function focusStep(target: Operation) {
    pause()
    clear()
    highlight(target)
    clock.pause()
    const time = toOutput(edited, target.start)
    if (original) {
      clock.tick(time)
      compare(false)
    } else clock.seek(time)
  }

  return {
    clock,
    displayed,
    timeline,
    original,
    candidate,
    layer,
    range,
    mark,
    selected,
    select,
    op,
    highlight,
    previewVersion,
    toggle,
    clear,
    group,
    chooseGroup: (next?: TrackSelection) => {
      clear()
      setGroup(next)
    },
    resetPlayback,
    position,
    selectAfterEdit,
    seekCue,
    viewStep,
    focusStep,
  }
}
