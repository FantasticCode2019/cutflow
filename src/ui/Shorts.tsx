import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { CirclePlay, Square } from 'lucide-react'
import { frameSize } from '../core/frameSize'
import { proofPlan } from '../core/proof'
import { createShortVersions, shortsRequest, type ShortPick } from '../core/shorts'
import { compile } from '../core/timeline'
import type { Project, Variant } from '../core/types'
import { Modal, stamp } from './common'
import { captionFrames } from './Preview'
import './shorts.css'

interface Props {
  project: Project
  llm: string | null
  remaining: number
  save: (versions: Variant[]) => void
  close: () => void
}

const message = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  )

// The original sequence may contain cuts, speed changes and multiple files.
// Render its retained output window so auditioning never plays a deleted take.
function Audition({ project, pick }: { project: Project; pick: ShortPick }) {
  const video = useRef<HTMLVideoElement>(null)
  const [progress, report] = useState(0)
  const [ready, show] = useState(false)
  const [error, warn] = useState('')
  useEffect(() => {
    const ctrl = new AbortController()
    const { signal } = ctrl
    const player = video.current!
    let rendering = false
    const stop = window.cutflow.onProofProgress(report)
    async function play() {
      try {
        const timeline = compile(project)
        const range: [number, number] = [pick.outputStart, pick.outputEnd]
        const { imageRange } = proofPlan(timeline, range)
        const frames = await captionFrames(timeline, frameSize(project, 360), signal, imageRange)
        signal.throwIfAborted()
        rendering = true
        const proof = await window.cutflow.proof(project, frames, 'current', 720, range)
        signal.throwIfAborted()
        rendering = false
        player.src = proof.url
        show(true)
        await player.play()
      } catch (e) {
        rendering = false
        if (!signal.aborted) warn(message(e))
      }
    }
    void play()
    return () => {
      ctrl.abort()
      stop()
      if (rendering) window.cutflow.cancel('proof')
      player.pause()
      player.removeAttribute('src')
      player.load()
    }
  }, [project, pick])
  return (
    <>
      <video ref={video} hidden={!ready} controls playsInline aria-label="短片试听" />
      {error ? (
        <span className="error" role="alert">
          {error}
        </span>
      ) : (
        !ready && <span role="status">正在合成画面和混音 · {Math.round(progress * 100)}%</span>
      )}
    </>
  )
}

export function Shorts({ project, llm, remaining, save, close }: Props) {
  const [count, setCount] = useState('3')
  const [seconds, setSeconds] = useState('30')
  const [prompt, setPrompt] = useState('')
  const [picks, suggest] = useState<ShortPick[]>([])
  const [selected, select] = useState<ShortPick[]>([])
  const [focus, highlight] = useState(0)
  const [playing, listen] = useState(false)
  const [pending, wait] = useState(false)
  const [error, warn] = useState('')
  const task = useRef<symbol | null>(null)
  const unavailable = !llm
    ? '请先在设置中心配置并启用剪辑模型。'
    : !project.transcript?.length
      ? '请先在「逐字稿」里识别语音或导入字幕。'
      : ''

  function cancel() {
    if (!task.current) return
    task.current = null
    window.cutflow.cancel('intelligence')
  }
  useLayoutEffect(() => cancel, [])

  async function recommend(event: FormEvent) {
    event.preventDefault()
    if (task.current || unavailable) return
    const token = Symbol()
    task.current = token
    wait(true)
    warn('')
    try {
      const request = shortsRequest(project, { count: Number(count), seconds: Number(seconds), prompt })
      const raw = await window.cutflow.intelligence('shorts', request.payload)
      if (task.current !== token) return
      const result = request.decode(raw)
      suggest(result)
      select(result.slice(0, remaining))
      highlight(0)
    } catch (e) {
      if (task.current === token) warn(message(e))
    } finally {
      if (task.current === token) {
        task.current = null
        wait(false)
      }
    }
  }

  function apply() {
    try {
      save(
        createShortVersions(
          project,
          picks.filter((item) => selected.includes(item)),
        ),
      )
    } catch (e) {
      warn(message(e))
    }
  }

  const current = picks[focus]
  return (
    <Modal title="长片拆短片" close={close}>
      <div className="shorts">
        {!picks.length ? (
          <form onSubmit={recommend}>
            <p>从当前剪辑里提取不同主题的连续片段。逐条试听，再把喜欢的短片保存为独立方案。</p>
            <fieldset disabled={pending || !!unavailable}>
              <label>
                推荐条数
                <input
                  type="number"
                  min={1}
                  max={10}
                  required
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                />
              </label>
              <label>
                单条时长上限（秒）
                <input
                  type="number"
                  min={5}
                  max={180}
                  required
                  value={seconds}
                  onChange={(e) => setSeconds(e.target.value)}
                />
              </label>
              <label>
                主题要求
                <input
                  placeholder="可选，如每条讲清一个操作步骤"
                  maxLength={500}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                />
              </label>
            </fieldset>
            {unavailable ? (
              <p role="alert">{unavailable}</p>
            ) : (
              <small>确认后会向 {llm} 发送完整可见的台词、成片时间和剪辑要求，不上传音视频。</small>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <footer>
              {pending ? (
                <>
                  <span role="status">正在推荐短片…</span>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      cancel()
                      wait(false)
                    }}
                  >
                    取消推荐
                  </button>
                </>
              ) : (
                <button className="primary" type="submit" disabled={!!unavailable}>
                  推荐短片
                </button>
              )}
            </footer>
          </form>
        ) : (
          <>
            <div className="shorts-review">
              <div className="shorts-list" aria-label="推荐短片列表" role="list">
                {picks.map((item, i) => {
                  const active = focus === i
                  const stop = active && playing
                  return (
                    <div key={item.start} role="listitem" className={active ? 'active' : ''}>
                      <div className="shorts-heading">
                        <input
                          type="checkbox"
                          aria-label={'选择短片 · ' + item.title}
                          checked={selected.includes(item)}
                          onChange={(e) => {
                            warn('')
                            select(
                              e.target.checked ? [...selected, item] : selected.filter((p) => p !== item),
                            )
                          }}
                        />
                        <button
                          aria-pressed={active}
                          title="查看台词"
                          onClick={() => {
                            if (!active) listen(false)
                            highlight(i)
                          }}
                        >
                          {item.title}
                        </button>
                        <button
                          className="shorts-play"
                          aria-label={(stop ? '停止试听 · ' : '试听 · ') + item.title}
                          onClick={() => {
                            highlight(i)
                            listen(!stop)
                          }}
                        >
                          {stop ? <Square /> : <CirclePlay />}
                          {stop ? '停止' : '试听'}
                        </button>
                      </div>
                      <small>
                        原序列 {stamp(item.start)} – {stamp(item.end)} · 成片{' '}
                        {stamp(item.outputEnd - item.outputStart)}
                      </small>
                      <p>{item.reason}</p>
                    </div>
                  )
                })}
              </div>
              <section>
                <div className="shorts-player">
                  {playing ? (
                    <Audition key={focus} project={project} pick={current} />
                  ) : (
                    <button onClick={() => listen(true)}>
                      <CirclePlay />
                      试听第 {focus + 1} 条
                    </button>
                  )}
                </div>
                <small>第 {focus + 1} 条 · 台词</small>
                <p>{current.text}</p>
              </section>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <footer>
              <button
                onClick={() => {
                  listen(false)
                  suggest([])
                  warn('')
                }}
              >
                重新设置
              </button>
              <div className="spacer" />
              <small>
                已选 {selected.length} / {picks.length} ·{' '}
                {selected.length > remaining ? '仅剩 ' + remaining + ' 个方案位置' : '保留当前剪辑'}
              </small>
              <button
                className="primary"
                disabled={!selected.length || selected.length > remaining}
                onClick={apply}
              >
                保存为独立方案
              </button>
            </footer>
          </>
        )}
      </div>
    </Modal>
  )
}
