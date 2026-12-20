import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Bridge, OpenedProject, ProjectOrigin } from '../core/bridge'
import { checkTrackLocks, type TrackId } from '../core/trackLocks'
import { blank } from '../core/document'
import { appendEdit, openHistory, restoreEdit, type EditorHistory } from '../core/editorHistory'
import { priorSteps, type Entry } from '../core/history'
import { reconnectHistory } from '../core/reconnect'
import type { Asset, Project } from '../core/types'
import type { useAssistantSession } from './useAssistantSession'
import { useDraftBackup } from './useDraftBackup'
import { useEditorPlayback } from './useEditorPlayback'

interface Options {
  api: Pick<Bridge, 'save' | 'backup' | 'forget'>
  assistant: Pick<ReturnType<typeof useAssistantSession>, 'session' | 'sessionKey' | 'restoreSession'>
  pause: () => void
  report: (error: unknown) => void
  notify: (message: string) => void
}

export function useEditorProject({ api, assistant, pause, report, notify }: Options) {
  const [state, setState] = useState(() => openHistory(blank(), '新建工程'))
  const current = useRef(state)
  // Locks persist separately from undo history. Keep a ref so late assistant or
  // import callbacks cannot bypass a lock enabled after the job started.
  const [locks, setLocks] = useState<ReadonlySet<TrackId>>(() => new Set())
  const lockRef = useRef(locks)
  function toggleLock(id?: TrackId) {
    pause()
    notify('')
    const next = new Set(lockRef.current)
    if (!id) next.clear()
    else if (next.has(id)) next.delete(id)
    else next.add(id)
    lockRef.current = next
    setLocks(next)
  }
  const { history, future, edited } = state
  const project = history.at(-1)!.project
  const playback = useEditorPlayback(project, edited, pause)
  const { session, sessionKey, restoreSession } = assistant
  const lockKey = [...locks].sort().join()
  const lockedProject = useMemo(
    () => (locks.size ? { ...project, trackLocks: [...locks] } : project),
    [project, locks],
  )
  const projectFile = useMemo(
    () => (session ? { ...lockedProject, assistant: session } : lockedProject),
    [lockedProject, session],
  )
  const [saved, markSaved] = useState<{ project?: Project; sessionKey?: string; lockKey: string }>({
    project,
    lockKey,
  })
  const unsaved = saved.project !== project || saved.sessionKey !== sessionKey || saved.lockKey !== lockKey
  const { draftKey, backupState, switchDraft } = useDraftBackup({
    api,
    projectFile,
    history,
    unsaved,
    report,
  })
  const saveId = useRef(0)
  const [origin, setOrigin] = useState<ProjectOrigin>()
  const latestFile = useRef(projectFile)
  useLayoutEffect(() => {
    latestFile.current = projectFile
  }, [projectFile])

  // A callback retained by a panel or an async task may outlive the edit
  // that created it. File revisions alone are not unique across projects.
  function isCurrent() {
    return current.current === state
  }

  function publish(next: EditorHistory) {
    current.current = next
    setState(next)
  }

  function replace(
    next: Project,
    action: string,
    recovery?: string,
    previous: Entry[] = [],
    relinked = false,
    source?: ProjectOrigin,
  ) {
    const opened = openHistory(next, action, previous)
    const restoredSession = restoreSession(next)
    saveId.current++
    setOrigin(source)
    switchDraft(recovery)
    pause()
    lockRef.current = new Set(next.trackLocks)
    setLocks(lockRef.current)
    playback.resetPlayback()
    publish(opened)
    markSaved({
      project: recovery || relinked ? undefined : opened.history.at(-1)!.project,
      sessionKey: restoredSession,
      lockKey: [...lockRef.current].sort().join(),
    })
  }

  function commit(change: Partial<Project>, action: string, automatic = false) {
    if (!isCurrent()) return
    if (!automatic) pause()
    try {
      const next = appendEdit(state, change, action)
      checkTrackLocks(lockRef.current, project, edited, next.history.at(-1)!.project, next.edited)
      playback.position(next.history.at(-1)!.project, next.edited)
      publish(next)
      return next.edited
    } catch (e) {
      if (automatic) pause()
      report(e)
    }
  }

  function reconnect(id: string, replacement: Asset) {
    if (!isCurrent() || playback.candidate) return false
    const next = reconnectHistory(state, id, replacement)
    // Positions do not change on a relink. Mapping by the old asset ID
    // would jump to zero while previewing the very shot we just repaired.
    pause()
    playback.clock.pause()
    playback.clear()
    publish(next)
    return true
  }

  function restore(index: number) {
    if (!isCurrent()) return
    pause()
    const next = restoreEdit(state, index)
    if (!next) return
    try {
      checkTrackLocks(lockRef.current, project, edited, next.history.at(-1)!.project, next.edited)
    } catch (e) {
      report(e)
      return
    }
    playback.position(next.history.at(-1)!.project, next.edited, true)
    publish(next)
  }

  const undo = !playback.candidate && history.length > 1 ? () => restore(history.length - 2) : undefined
  const redo = !playback.candidate && future.length ? () => restore(history.length) : undefined

  async function save(reload: (doc: OpenedProject) => void) {
    if (!isCurrent()) return
    pause()
    const id = ++saveId.current
    try {
      // An edit made during a save remains dirty. Switching files or
      // starting a newer save invalidates the old completion entirely.
      const result = await api.save(projectFile, priorSteps(history), origin)
      if (!result || id !== saveId.current) return
      if ('reload' in result) {
        if (!isCurrent() || latestFile.current !== projectFile)
          throw Error('当前窗口又有新修改，已保留编辑，请重新核对后再加载')
        reload(result.reload)
        return
      }
      setOrigin(result.saved)
      markSaved({ project, sessionKey, lockKey })
      notify('已保存工程')
    } catch (e) {
      if (id === saveId.current) report(e)
    }
  }

  function canReplace() {
    return !unsaved || window.confirm('当前工程还未保存，确定放弃修改吗？')
  }
  return {
    project,
    origin,
    locks,
    toggleLock,
    projectFile,
    lockedProject,
    playback,
    history,
    edited,
    unsaved,
    draftKey,
    backupState,
    isCurrent,
    canReplace,
    replace,
    reconnect,
    commit,
    restore,
    undo,
    redo,
    save,
  }
}
