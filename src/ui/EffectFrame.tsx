import { useLayoutEffect, useRef, useState } from 'react'
import { effectFramePlan } from '../core/effectPreview'
import { frameSize } from '../core/frameSize'
import type { Operation, Project } from '../core/types'
import { captionFrames } from './Preview'
import { stamp } from './common'
import './effectFrame.css'

type Status =
  | { state: 'waiting' | 'hint' | 'error'; message: string }
  | { state: 'ready'; time: number; shifted: boolean; frame: number; wait: number; hit: boolean }
const waiting: Status = { state: 'waiting', message: '正在合成预览帧…' }

export function EffectFrame({ project, draft, time }: { project: Project; draft: Operation; time: number }) {
  const video = useRef<HTMLVideoElement>(null)
  const [status, show] = useState<Status>(waiting)
  const [retry, refresh] = useState(0)

  useLayoutEffect(() => {
    const v = video.current!
    if (draft.effect === 'lut' && !draft.params?.cube) {
      show({ state: 'hint', message: '载入 .cube 文件后预览调色效果' })
      return
    }
    show(waiting)
    const started = performance.now()
    const ctrl = new AbortController()
    const { signal } = ctrl
    let inFlight = false
    let callback: number | undefined
    function stop() {
      if (signal.aborted) return
      ctrl.abort()
      clearTimeout(timer)
      clearTimeout(deadline)
      if (inFlight) window.cutflow.cancel('proof')
      if (callback !== undefined) v.cancelVideoFrameCallback(callback)
      v.onerror = null
      v.removeAttribute('src')
      v.load()
    }
    function fail(message: string) {
      if (signal.aborted) return
      stop()
      show({ state: 'error', message })
    }
    async function render() {
      let plan: ReturnType<typeof effectFramePlan>
      try {
        plan = effectFramePlan(project, draft, time)
      } catch (e) {
        clearTimeout(deadline)
        show({ state: 'hint', message: (e as Error).message })
        return
      }
      const { target, timeline, frame, imageRange, range, shifted } = plan
      try {
        const frames = await captionFrames(timeline, frameSize(target, 360), signal, imageRange)
        signal.throwIfAborted()
        inFlight = true
        const proof = await window.cutflow.proof(target, frames, 'current', 720, range)
        inFlight = false
        signal.throwIfAborted()
        v.onerror = () => fail('预览帧解码失败')
        v.src = proof.url
        // Include input debounce, composition and decode. IPC completion alone
        // does not mean a decoded frame reached the compositor.
        callback = v.requestVideoFrameCallback((now, meta) => {
          if (signal.aborted) return
          clearTimeout(deadline)
          const wait = Math.round(Math.max(now, meta.expectedDisplayTime) - started)
          show({ state: 'ready', frame, time: range[0], shifted, wait, hit: proof.hit })
        })
      } catch (e) {
        inFlight = false
        fail((e as Error).message)
      }
    }
    const timer = setTimeout(render, 180)
    const deadline = setTimeout(() => fail('预览用时过长，请重试或应用后查看合成预览'), 20_000)
    return stop
  }, [project, draft, time, retry])

  const ready = status.state === 'ready'
  return (
    <section
      className="effect-frame"
      aria-label="效果草稿预览"
      data-state={status.state}
      data-frame={ready ? status.frame : undefined}
      data-wait-ms={ready ? status.wait : undefined}
      data-hit={ready ? status.hit : undefined}
    >
      <h2>草稿预览</h2>
      <div className="effect-frame-image">
        <video ref={video} muted playsInline preload="auto" aria-label="效果预览帧" />
        {!ready && (
          <div role="status">
            {status.message}
            {status.state === 'error' && (
              <button type="button" className="secondary" onClick={() => refresh((n) => n + 1)}>
                重试预览
              </button>
            )}
          </div>
        )}
      </div>
      <small>
        {ready && (
          <>
            {status.shifted ? '效果范围内最近帧' : '当前帧'} · {stamp(status.time)}
            <span title="从参数变化到首帧显示">
              {status.hit ? '缓存 · ' : ''}
              {status.wait} ms
            </span>
          </>
        )}
      </small>
    </section>
  )
}
