import { useEffect, useRef, useState } from 'react'
import { Clapperboard, Film, Music2, Search, Loader, X } from 'lucide-react'
import type { Project, Timeline } from '../core/types'
import { checkProject } from '../core/document'
import { checkTrackLocks } from '../core/trackLocks'
import { animate, layers, storyStyles, type StoryLayer } from '../core/creative'
import { graphicStyles } from '../core/graphics'
import { Modal, stamp } from './common'
import { CreativeScenes } from './CreativeScenes'
import { MusicStudio } from './MusicStudio'
import './creativeStudio.css'

type Props = {
  openSearch: () => void
  project: Project
  timeline: Timeline
  close: () => void
  commit: (patch: Partial<Project>, label: string) => Timeline | boolean | void
}
export type Work = {
  project: Project
  timeline: Timeline
  apply: (patch: () => Partial<Project>, label: string) => void
  run: (message: string, job: (progress: (text?: string) => void) => Promise<void>) => void
  warn: (text: string) => void
}
const tabs = [
  { label: '镜头检索', icon: Search },
  { label: '演示粗剪', icon: Film },
  { label: '音乐卡点', icon: Music2 },
  { label: '脚本动画', icon: Clapperboard },
]
export function CreativeStudio({ project, timeline, close, commit, openSearch }: Props) {
  const [tab, view] = useState(0)
  const [busy, setBusy] = useState('')
  const [message, warn] = useState('')
  const token = useRef<AbortController | null>(null)
  function stop() {
    if (!token.current) return
    token.current.abort()
    token.current = null
    window.cutflow.cancel('scenes')
    window.cutflow.cancel('intelligence')
    setBusy('')
  }
  useEffect(() => stop, [])
  function run(status: string, job: (progress: (s?: string) => void) => Promise<void>) {
    if (token.current) return
    const current = new AbortController()
    token.current = current
    setBusy(status)
    warn('')
    void job((next) => {
      current.signal.throwIfAborted()
      if (next) setBusy(next)
    })
      .catch((e: Error) => {
        if (!current.signal.aborted)
          warn(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      })
      .finally(() => {
        if (token.current === current) {
          token.current = null
          setBusy('')
        }
      })
  }
  function apply(build: () => Partial<Project>, label: string) {
    warn('')
    try {
      const patch = build()
      const next = { ...project, ...patch }
      checkTrackLocks(new Set(project.trackLocks), project, timeline, next, checkProject(next))
      if (commit(patch, label)) close()
      else warn('工程状态已变化或轨道已锁定，请检查后重试')
    } catch (e) {
      warn((e as Error).message)
    }
  }
  const work = { project, timeline, apply, run, warn }
  return (
    <Modal
      title="智能创作"
      close={() => {
        stop()
        close()
      }}
    >
      <div className="creation">
        <nav>
          {tabs.map(({ label, icon: Icon }, i) => (
            <button
              key={label}
              disabled={!!busy}
              aria-pressed={tab === i}
              onClick={() => {
                warn('')
                view(i)
              }}
            >
              <Icon />
              {label}
            </button>
          ))}
          <button type="button" disabled={!!busy} onClick={openSearch}>
            <Search />
            跨素材搜索
          </button>
        </nav>
        <fieldset disabled={!!busy}>
          {tab < 2 ? (
            <CreativeScenes {...work} cutting={tab === 1} />
          ) : tab === 2 ? (
            <MusicStudio {...work} />
          ) : (
            <ScriptAnimation {...work} />
          )}
        </fieldset>
        <div className="creation-status" aria-live="polite">
          {busy ? (
            <>
              <Loader className="spin" />
              <span>{busy}</span>
              <button onClick={stop} className="secondary">
                取消
              </button>
            </>
          ) : message ? (
            <span role="alert" className="error">
              {message}
            </span>
          ) : (
            <small>智能操作使用设置中心的剪辑模型。应用前可核对结果，应用后可一次撤销。</small>
          )}
        </div>
      </div>
    </Modal>
  )
}

function ScriptAnimation({ project, timeline: t, apply, run }: Work) {
  const [script, edit] = useState('')
  const [withCues, include] = useState(false)
  const [plan, setPlan] = useState<StoryLayer[]>([])
  const captions = t.captions
    .slice(0, 200)
    .map(({ start, end, text }) => ({ start, end, text: text.slice(0, 400) }))
  function compose() {
    run('正在编排图文与时间…', async (progress) => {
      const result = await window.cutflow.intelligence('animation', {
        script: script.trim(),
        duration: t.duration,
        styles: storyStyles,
        captions: withCues ? captions : [],
      })
      progress()
      setPlan(layers(result, t.duration))
    })
  }
  function change(i: number, partial: Partial<StoryLayer>) {
    setPlan(plan.map((row, k) => (k === i ? { ...row, ...partial } : row)))
  }
  if (!t.duration) return <p>先把视频添加到主轨，即可按脚本生成标题、章节和重点标注。</p>
  return (
    <>
      <label>
        脚本或画面说明 · 成片时长 {stamp(t.duration)}
        <textarea
          value={script}
          maxLength={12000}
          placeholder="例如，开头用标题卡介绍产品，在操作步骤出现时加入章节标签，最后展示总结。"
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      <div className="creation-row">
        <label className="row-check">
          <input
            type="checkbox"
            checked={withCues}
            disabled={!captions.length}
            onChange={(e) => include(e.target.checked)}
          />
          附带成片字幕（前 {captions.length} 条）
        </label>
        <button className="secondary" disabled={!script.trim() && !withCues} onClick={compose}>
          生成动画方案
        </button>
      </div>
      {!!plan.length && (
        <>
          <p>调整起止秒数、模板和文字。每条图文会独立写入效果轨，重叠时请核对遮挡。</p>
          <div className="creation-list">
            {plan.map(({ start, end, text, style }, i) => (
              <div key={i} className="creation-row story-row">
                <input
                  aria-label={'起点 ' + (i + 1)}
                  type="number"
                  step="0.01"
                  min={0}
                  value={start}
                  onChange={(e) => change(i, { start: +e.target.value })}
                />
                <input
                  aria-label={'终点 ' + (i + 1)}
                  type="number"
                  step="0.01"
                  max={t.duration}
                  value={end}
                  onChange={(e) => change(i, { end: +e.target.value })}
                />
                <select
                  aria-label={'图文模板 ' + (i + 1)}
                  value={style}
                  onChange={(e) => change(i, { style: e.target.value })}
                >
                  {storyStyles.map((s) => (
                    <option key={s} value={s}>
                      {graphicStyles[s]}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={'图文内容 ' + (i + 1)}
                  maxLength={500}
                  value={text}
                  onChange={(e) => change(i, { text: e.target.value })}
                />
                <button
                  aria-label={'移除图文 ' + (i + 1)}
                  onClick={() => setPlan(plan.filter((_, k) => k !== i))}
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
          <footer>
            <button
              className="primary"
              onClick={() => apply(() => animate(project, plan), '脚本动画 · ' + plan.length + ' 条')}
            >
              应用动画
            </button>
          </footer>
        </>
      )}
    </>
  )
}
