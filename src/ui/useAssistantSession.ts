import { useMemo, useState } from 'react'
import {
  addTurn,
  recentPrompts,
  reconcileTurns,
  resumeAnalysis,
  sessionFor,
  type Analysis,
  type Turn,
} from '../core/assistantSession'
import type { Operation, Project } from '../core/types'

export function useAssistantSession(revokePendingRequest: () => void) {
  const [analysis, checkpoint] = useState<Analysis>()
  const [turns, setTurns] = useState<Turn[]>([])
  const [anchor, pin] = useState<string>()
  const [includeHistory, shareHistory] = useState(false)
  const [includeText, share] = useState(false)
  const [model, setModel] = useState(false)
  const [prompt, type] = useState('')
  const session = useMemo(() => sessionFor(turns, analysis), [turns, analysis])
  const sessionKey = useMemo(() => JSON.stringify(session), [session])

  function resetContext() {
    pin(undefined)
    shareHistory(false)
  }

  function restoreSession(file: Project) {
    const restored = resumeAnalysis(file)
    const conversation = file.assistant?.turns ?? []
    checkpoint(restored)
    setTurns(conversation)
    resetContext()
    share(false)
    type('')
    return JSON.stringify(sessionFor(conversation, restored))
  }

  function remember(text: string, reply: string, ids: string[], id?: string) {
    setTurns((previous) => addTurn(previous, text, reply, ids, id))
    resetContext()
  }

  function reconcile(operations: Operation[]) {
    setTurns((previous) => reconcileTurns(previous, operations))
  }

  // An explicit context grant applies to one prompt only.
  function takeContext() {
    const reference = anchor ? turns.find((t) => t.id === anchor) : turns.at(-1)
    const previous = includeHistory ? recentPrompts(turns, anchor) : undefined
    shareHistory(false)
    return { reference, previous }
  }

  const controls = {
    turns,
    anchor,
    includeHistory,
    includeText,
    model,
    prompt,
    type,
    pin(id?: string) {
      revokePendingRequest()
      pin(id)
      shareHistory(false)
    },
    shareHistory(value: boolean) {
      revokePendingRequest()
      shareHistory(value)
    },
    clearTurns() {
      revokePendingRequest()
      setTurns([])
      resetContext()
    },
    setModel(value: boolean) {
      revokePendingRequest()
      share(false)
      shareHistory(false)
      setModel(value)
    },
    share(value: boolean) {
      revokePendingRequest()
      share(value)
    },
  }
  return {
    controls,
    analysis,
    checkpoint,
    session,
    sessionKey,
    remember,
    reconcile,
    restoreSession,
    takeContext,
    clearTextSharing: () => share(false),
  }
}
