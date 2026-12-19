import { useRef, useState } from 'react'
import type { Bridge, Capability } from '../core/bridge'
import { record } from './recorder'

type Trigger = 'pointer' | 'key'

export function useAssistantActivity(
  api: Pick<Bridge, 'cancel' | 'previewSpeech' | 'transcribe'>,
  report: (error: unknown) => void,
) {
  const [running, run] = useState(false)
  const [busy, work] = useState('')
  const [listening, setListening] = useState<number>()
  const [speech, setSpeech] = useState<string>()
  const recorder = useRef<Awaited<ReturnType<typeof record>> | null>(null)
  const voice = useRef<Trigger | null>(null)
  const epoch = useRef(0)
  // A correction should not implicitly resume a plan the user paused.
  const stopBefore = useRef<string | undefined>(undefined)

  function pause() {
    epoch.current++
    if (busy) {
      api.cancel('assistant')
      api.cancel('intelligence')
    }
    voice.current = null
    recorder.current?.cancel()
    recorder.current = null
    setListening(undefined)
    setSpeech(undefined)
    run(false)
    work('')
  }

  function revokePendingRequest() {
    // A microphone callback captures sharing choices at release. Reject
    // late results if the user changes the model or its allowed context.
    if (busy || speech !== undefined) pause()
  }

  async function startRecording(source: Trigger, asr: NonNullable<Capability['asr']>) {
    const id = epoch.current
    voice.current = source
    setListening(0)
    setSpeech('')
    const fail = (e: unknown) => {
      if (id !== epoch.current) return
      pause()
      report(e)
    }
    try {
      const mic = await record(
        asr === 'local'
          ? {
              recognize: api.previewSpeech,
              update: (text) => {
                if (id === epoch.current && voice.current) setSpeech(text)
              },
              cancel: () => api.cancel('voice-preview'),
            }
          : undefined,
        fail,
      )
      if (id !== epoch.current || !voice.current) mic.cancel()
      else {
        recorder.current = mic
        setListening(performance.now())
      }
    } catch (e) {
      fail(e)
    }
  }

  async function finishRecording(source: Trigger, submit: (text: string) => Promise<unknown>) {
    if (voice.current !== source) return
    voice.current = null
    setListening(undefined)
    const mic = recorder.current
    recorder.current = null
    if (!mic) {
      pause()
      return report('请等待麦克风就绪后再松开')
    }
    const id = epoch.current
    work('正在识别语音')
    try {
      const data = await mic.stop()
      if (id !== epoch.current) return
      const text = await api.transcribe(data)
      if (id === epoch.current) {
        work('')
        setSpeech(undefined)
        await submit(text)
      }
    } catch (e) {
      if (id === epoch.current) {
        work('')
        setSpeech(undefined)
        report(e)
      }
    }
  }

  return {
    running,
    run,
    busy,
    work,
    listening,
    speech,
    epoch,
    stopBefore,
    pause,
    revokePendingRequest,
    isRecording: () => voice.current !== null,
    startRecording,
    finishRecording,
  }
}
