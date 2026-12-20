import { useEffect, useRef, useState } from 'react'
import { CirclePause, CirclePlay, LoaderCircle } from 'lucide-react'
import { frameSize } from '../core/frameSize'
import { nearbyPlan, refreshBands, type ReadyBand } from '../core/nearby'
import type { Project, Timeline } from '../core/types'
import type { Transport } from './common'
import type { captionFrames } from './Preview'
import './nearbyProof.css'

type Props = {
  project: Project
  timeline: Timeline
  clock: Transport
  blocked: boolean
  open: () => void
  frames: typeof captionFrames
  onBands: (bands: ReadyBand[]) => void
}
const pref = 'cutflow-idle-proof'
export function NearbyProof({ project, timeline, clock, blocked, open, frames, onBands }: Props) {
  const [enabled, enable] = useState(() => {
    try {
      return localStorage.getItem(pref) === 'on'
    } catch {
      return false
    }
  })
  const bands = useRef<ReadyBand[]>([])
  const [state, status] = useState<'idle' | 'working' | 'ready' | 'manual'>('idle')

  useEffect(() => {
    if (bands.current.length) {
      bands.current = refreshBands(bands.current, project, timeline)
      onBands(bands.current)
    }
  }, [project, timeline, onBands])

  useEffect(() => {
    status('idle')
    if (!enabled || blocked || !timeline.duration) return
    let timer: number | undefined
    let idle: number | undefined
    let active: AbortController | undefined
    let submitted = false
    function cancel() {
      window.clearTimeout(timer)
      if (idle !== undefined) window.cancelIdleCallback(idle)
      active?.abort()
      if (submitted) window.cutflow.cancel('warmProof')
      submitted = false
    }
    async function warm(time: number) {
      const ctrl = new AbortController()
      active = ctrl
      try {
        const plan = nearbyPlan(project, timeline, time)
        if (!plan) return status('manual')
        if (bands.current.some((band) => band.key === plan.key)) return status('ready')
        status('working')
        const images = await frames(timeline, frameSize(project, 360), ctrl.signal, plan.imageRange)
        ctrl.signal.throwIfAborted()
        if (time !== clock.time || document.hidden || document.querySelector('dialog[open]'))
          return status('idle')
        submitted = true
        const result = await window.cutflow.warmProof(project, images, plan.range)
        ctrl.signal.throwIfAborted()
        if (result.continuous) return status('manual')
        const { range, key } = plan
        bands.current = [{ range, key }, ...bands.current.filter((b) => b.range[0] !== range[0])].slice(0, 24)
        onBands(bands.current)
        status('ready')
      } catch {
        if (!ctrl.signal.aborted) status('manual')
      } finally {
        if (active === ctrl) submitted = false
      }
    }
    function schedule(time: number) {
      cancel()
      status('idle')
      if (document.hidden) return
      timer = window.setTimeout(() => {
        idle = window.requestIdleCallback(() => void warm(time), { timeout: 1200 })
      }, 1500)
    }
    const stop = clock.subscribe(schedule)
    const visible = () => schedule(clock.time)
    document.addEventListener('visibilitychange', visible)
    return () => {
      stop()
      cancel()
      document.removeEventListener('visibilitychange', visible)
    }
  }, [enabled, blocked, timeline, project, clock, onBands, frames])

  const label = enabled ? '暂停后台合成' : '开启后台合成'
  const hint =
    state === 'working'
      ? '正在合成附近画面和混音'
      : state === 'manual'
        ? '此段请点击附近手动合成'
        : state === 'ready'
          ? '已合成，时间尺上标为绿色'
          : '暂停播放后空闲合成，播放和拖动时自动让位'
  return (
    <div className={'nearby-proof ' + state}>
      <button
        className="near-watch"
        onClick={open}
        aria-label="合成播放头附近"
        title={'合成播放头所在的 4 秒区间 · ' + hint}
      >
        附近
      </button>
      <button
        aria-label={label}
        aria-pressed={enabled}
        title={label + ' · ' + hint}
        onClick={() => {
          enable(!enabled)
          try {
            localStorage.setItem(pref, enabled ? 'off' : 'on')
          } catch {}
        }}
      >
        {state === 'working' ? <LoaderCircle className="spin" /> : enabled ? <CirclePause /> : <CirclePlay />}
        <span>预热</span>
      </button>
    </div>
  )
}
