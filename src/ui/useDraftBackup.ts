import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Bridge } from '../core/bridge'
import { priorSteps, type Entry } from '../core/history'
import type { Project } from '../core/types'

type Options = {
  api: Pick<Bridge, 'backup' | 'forget'>
  projectFile: Project
  history: Entry[]
  unsaved: boolean
  report: (error: unknown) => void
}

const idleDelayMs = 1200
const maxDelayMs = 5000

export function useDraftBackup({ api, projectFile, history, unsaved, report }: Options) {
  const [draftKey, setDraftKey] = useState<string>(() => crypto.randomUUID())
  const [backupState, setBackupState] = useState('')
  const firstEdit = useRef(0)
  // Unrelated editor renders must not restart the save timer.
  const reportFailure = useEffectEvent(report)

  useEffect(() => {
    if (!unsaved) {
      firstEdit.current = 0
      setBackupState('')
      void api.forget(draftKey).catch(reportFailure)
      return
    }
    let active = true
    firstEdit.current ||= Date.now()
    setBackupState('待自动保存')
    const remaining = firstEdit.current + maxDelayMs - Date.now()
    const timer = setTimeout(
      () => {
        firstEdit.current = 0
        api.backup(draftKey, projectFile, priorSteps(history)).then(
          () => {
            if (active) setBackupState('已自动保存')
          },
          (e) => {
            if (active) {
              setBackupState('自动保存失败')
              reportFailure(e)
            }
          },
        )
      },
      Math.max(0, Math.min(idleDelayMs, remaining)),
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [api, draftKey, projectFile, unsaved, history])

  function switchDraft(recovery?: string) {
    if (unsaved && recovery !== draftKey) void api.forget(draftKey).catch(report)
    firstEdit.current = 0
    setDraftKey(recovery ?? crypto.randomUUID())
  }

  return { draftKey, backupState, switchDraft }
}
