import { useMemo, useState } from 'react'
import {
  attributeConflict,
  copySelection,
  pasteAttributes,
  pasteConflict,
  pasteSelection,
  type ClipAttribute,
  type TimelineClipboard,
} from '../core/clipboard'
import type { TrackSelection } from '../core/groupEditing'
import type { useEditorProject } from './useEditorProject'

type Action = 'copy' | 'duplicate' | 'paste' | 'attributes'
type Options = {
  editor: ReturnType<typeof useEditorProject>
  blocked: boolean
  pause: () => void
  notify: (message: string) => void
  report: (error: unknown) => void
}

export function useTimelineClipboard({ editor, blocked, pause, notify, report }: Options) {
  const [data, setData] = useState<TimelineClipboard>()
  const [choosing, choose] = useState(false)
  const { lockedProject: p, playback, edited: t, locks, commit } = editor
  const { group, selected, op, range, clock } = playback
  const readOnly = blocked || playback.original || !!playback.candidate || !t.duration
  const selection: TrackSelection = useMemo(
    () =>
      group ??
      (selected ? { clips: [t.clips.indexOf(selected)], ids: [] } : { clips: [], ids: op ? [op.id] : [] }),
    [t, group, selected, op],
  )

  // The pointer may change a range on every frame. Slice its media only on
  // demand. Click selections are stable until the next edit or selection.
  const source = useMemo(() => {
    if (readOnly) return { reason: '请切换到可编辑的成片时间线' }
    if (range) return {}
    try {
      return { snapshot: copySelection(p, selection, t) }
    } catch (error) {
      return { reason: (error as Error).message }
    }
  }, [p, t, selection, range, readOnly])

  const choices = useMemo(() => {
    if (range || source.reason || data?.attributes?.kind !== 'clip' || selection.ids.length) return
    return (['sound', 'motion', 'color'] as const).map((group) => ({
      group,
      reason: attributeConflict(p, t, data, selection, [group]),
    }))
  }, [data, p, range, selection, source, t])

  function conflict(action: Action) {
    if (readOnly) return source.reason
    if (action === 'paste') return data ? pasteConflict(t, data, clock.time, locks) : '请先复制时间线内容'
    if (action === 'attributes') {
      if (range) return '请点选要粘贴属性的目标'
      if (!data || source.reason) return source.reason ?? '请先复制属性来源'
      if (choices) return choices.every((option) => option.reason) ? choices[0].reason : undefined
      return attributeConflict(p, t, data, selection)
    }
    if (action === 'duplicate') {
      const current = source.snapshot
      if (current) return pasteConflict(t, current, current.end, locks)
      if (range && (locks.has('video') || locks.has('sound'))) return '视频或原声轨已锁定'
    }
    return source.reason
  }

  function run(action: Action, groups?: ClipAttribute[]) {
    if (readOnly || !editor.isCurrent()) return
    try {
      const reason = conflict(action)
      if (reason) return notify(reason)
      const current = () => source.snapshot ?? copySelection(p, range!, t)
      if (action === 'copy') {
        setData(current())
        return notify('已复制到工程剪贴板，可将播放头移至目标位置后粘贴')
      }
      pause()
      clock.pause()
      const style = action === 'attributes'
      if (style && choices && !groups) return choose(true)
      const result = style
        ? {
            project: pasteAttributes(p, data!, selection, groups),
            selection,
            time: clock.time,
            splitText: false,
          }
        : action === 'duplicate'
          ? pasteSelection(p, current())
          : pasteSelection(p, data!, clock.time)
      const label = style ? '粘贴属性' : action === 'duplicate' ? '创建副本' : '粘贴到播放头'
      const edited = commit(result.project, label)
      if (!edited) return
      clock.tick(result.time)
      const { clips, ids } = result.selection
      if (clips.length + ids.length > 1) playback.chooseGroup(result.selection)
      else if (clips.length) playback.select(edited.clips[clips[0]])
      else playback.highlight(result.project.operations.find((item) => item.id === ids[0]))
      notify(result.splitText ? '跨切点的字幕已分段保留原文，请校对文字' : '已' + label)
    } catch (error) {
      report(error)
    }
  }

  function shortcut(e: KeyboardEvent) {
    if (readOnly || e.altKey || document.querySelector('dialog[open]') || window.getSelection()?.toString())
      return
    const key = e.key.toLowerCase()
    const action =
      key === 'v'
        ? e.shiftKey
          ? 'attributes'
          : 'paste'
        : e.shiftKey
          ? undefined
          : key === 'c'
            ? 'copy'
            : key === 'd'
              ? 'duplicate'
              : undefined
    if (!action) return
    e.preventDefault()
    if (!e.repeat) run(action)
  }

  return {
    run,
    conflict,
    shortcut,
    choices: choosing ? choices : undefined,
    close: () => choose(false),
    clear: () => {
      setData(undefined)
      choose(false)
    },
  }
}
