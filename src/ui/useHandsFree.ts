import { useEffect, useRef, useState } from 'react'
import type { Capability } from '../core/bridge'

// Record complete WebM utterances. Analyser samples deliberately never leave
// the renderer. A short lead-in avoids clipping the first consonant.
export function useHandsFree(opts: {
  asr: Capability['asr']
  blocked: boolean
  session: string
  model: boolean
  interrupt: () => void
  submit: (text: string) => Promise<unknown>
  report: (e: unknown) => void
}) {
  const latest = useRef(opts)
  latest.current = opts
  const active = useRef<AbortController | null>(null)
  const [state, status] = useState('')
  function stop() {
    active.current?.abort()
    active.current = null
    status('')
  }
  useEffect(() => {
    if (opts.blocked) stop()
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stop()
    }
    window.addEventListener('blur', stop)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('blur', stop)
      window.removeEventListener('keydown', escape)
      stop()
    }
  }, [opts.blocked, opts.session, opts.asr, opts.model])

  async function toggle() {
    if (active.current) {
      stop()
      return
    }
    if (!opts.asr || opts.blocked) return
    if (
      !window.confirm(
        '开启连续语音？\n' +
          (opts.asr === 'remote' ? '检测到的每段语音将发送至配置的语音识别服务。' : '语音在本机识别。') +
          (opts.model ? '确认执行时指令会发送给剪辑模型。' : '') +
          '\n说话会暂停助手，停顿约一秒后分句。按 Esc、切换窗口或打开面板将停止。',
      )
    )
      return
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    status('启动麦克风')
    const fail = (e: unknown) => {
      if (signal.aborted) return
      stop()
      latest.current.report(e)
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      })
      const release = () => stream.getTracks().forEach((t) => t.stop())
      if (signal.aborted) {
        release()
        return
      }
      signal.addEventListener('abort', release, { once: true })
      const ctx = new AudioContext()
      signal.addEventListener(
        'abort',
        () => {
          void ctx.close()
          window.cutflow.cancel('dictation')
        },
        { once: true },
      )
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      ctx.createMediaStreamSource(stream).connect(analyser)
      const buf = new Float32Array(analyser.fftSize)
      await ctx.resume()
      if (signal.aborted) return
      let recorder: MediaRecorder | undefined
      let chunks: Blob[] = []
      let started = 0,
        spoken = 0,
        lastSound = 0
      let decoding = false
      const begin = () => {
        if (signal.aborted) return
        spoken = 0
        started = performance.now()
        chunks = []
        status('正在听')
        recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' })
        recorder.ondataavailable = (e) => {
          if (!signal.aborted) chunks.push(e.data)
        }
        recorder.onerror = () => fail(Error('连续录音中断，请重试'))
        recorder.start()
      }
      const finish = async () => {
        if (!recorder || decoding) return
        decoding = true
        const mic = recorder
        try {
          await new Promise<void>((resolve) => {
            mic.onstop = () => resolve()
            mic.stop()
          })
          if (signal.aborted) return
          if (!spoken || lastSound - spoken < 170) return
          status('识别中')
          const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer())
          if (signal.aborted) return
          const text = (await window.cutflow.dictate(bytes)).trim()
          if (signal.aborted || !text || latest.current.blocked) return
          if (/^(停止收音|关闭连续语音|停止录音)[。！!]*$/.test(text)) {
            stop()
            return
          }
          if (
            !/^(暂停|停止|停一下)(剪辑)?[。！!]*$/.test(text) &&
            !window.confirm('执行这条语音指令？\n' + text)
          )
            return
          if (!signal.aborted) void latest.current.submit(text).catch(fail)
        } catch (e) {
          fail(e)
        } finally {
          decoding = false
          if (!signal.aborted) begin()
        }
      }
      begin()
      const timer = window.setInterval(() => {
        if (signal.aborted || decoding) return
        if (stream.getAudioTracks().every((t) => t.readyState === 'ended')) return fail(Error('麦克风已断开'))
        analyser.getFloatTimeDomainData(buf)
        let energy = 0
        for (const v of buf) energy += v * v
        const now = performance.now()
        if (energy / buf.length > 0.00016) {
          lastSound = now
          if (!spoken) {
            spoken = now
            latest.current.interrupt()
            status('收音中')
          }
        }
        if ((spoken && (now - lastSound > 900 || now - spoken > 25000)) || (!spoken && now - started > 2000))
          void finish().catch(fail)
      }, 50)
      signal.addEventListener(
        'abort',
        () => {
          clearInterval(timer)
          if (recorder?.state === 'recording') recorder.stop()
          chunks = []
        },
        { once: true },
      )
    } catch {
      fail(Error('无法启动连续语音，请检查麦克风权限。'))
    }
  }
  return { state, toggle, stop }
}
