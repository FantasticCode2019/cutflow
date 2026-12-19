import { useEffect, useRef, useState } from 'react'
import type { Cue, Project, Timeline } from '../core/types'
import { sourceSpans } from '../core/sequence'
import { wordRange, cutWords } from '../core/wordCuts'
import { Modal, stamp } from './common'

type Props = {
  project: Project
  cue: Cue
  close: () => void
  commit: (edit: Partial<Project>, action: string) => Timeline | undefined
}

export function WordEditor({ project, cue, commit, close }: Props) {
  const [a, first] = useState(0)
  const [b, last] = useState(0)
  const [anchor, pick] = useState<number>()
  const range = wordRange(cue, a, b)
  const [start, left] = useState(range.start)
  const [end, right] = useState(range.end)
  const [message, report] = useState('')
  const [playing, play] = useState(false)
  const stop = useRef<() => void>(() => {})
  useEffect(() => () => stop.current(), [])
  const source = sourceSpans(project).find((s) => s.start <= cue.start + 1e-8 && s.end >= cue.end - 1e-8)
  function select(index: number) {
    stop.current()
    const from = Math.min(anchor ?? index, index),
      until = Math.max(anchor ?? index, index)
    const next = wordRange(cue, from, until)
    left(next.start)
    right(next.end)
    first(from)
    last(until)
    pick(anchor === undefined ? index : undefined)
    report('')
  }
  function listen(context: boolean) {
    stop.current()
    if (!source || !Number.isFinite(start) || !Number.isFinite(end) || start >= end)
      return report('该范围无法试听')
    const audio = new Audio(source.asset.url)
    const origin = source.in - source.start
    const from = origin + (context ? Math.max(cue.start, start - 0.8) : start)
    const until = origin + (context ? Math.min(cue.end, end + 0.8) : end)
    let timer = 0,
      done = false
    const halt = () => {
      if (done) return
      done = true
      window.clearInterval(timer)
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      play(false)
    }
    stop.current = halt
    play(true)
    audio.onended = halt
    audio.currentTime = from
    let jumped = false
    timer = window.setInterval(() => {
      if (audio.seeking) return
      if (context && !jumped && audio.currentTime >= origin + start) {
        audio.currentTime = origin + end
        jumped = true
      }
      if (audio.currentTime >= until) halt()
    }, 10)
    void audio.play().catch(() => {
      if (!done) {
        report('无法试听，请检查原片音轨')
        halt()
      }
    })
  }
  function apply() {
    try {
      stop.current()
      const operations = cutWords(project, cue, a, b, start, end)
      if (commit({ operations }, '逐字精剪 · ' + cue.text.slice(range.from, range.until).trim())) close()
      else report('无法应用剪辑，请检查轨道锁定状态和当前工程')
    } catch (e) {
      report((e as Error).message)
    }
  }
  return (
    <Modal title="字词精剪" close={close}>
      <section className="word-editor" onKeyDown={(e) => e.stopPropagation()}>
        <small>
          {stamp(cue.start)} – {stamp(cue.end)} · 原片语音识别时间，仅供定位，删除前请试听
        </small>
        <p>{cue.text}</p>
        <div className="word-pills">
          {cue.words!.map((w, i) => (
            <button key={i} type="button" aria-pressed={i >= a && i <= b} onClick={() => select(i)}>
              {w.text}
            </button>
          ))}
        </div>
        <small>点击一个词即可选中，再点击另一个词可连续选择。译文需要重新校对。</small>
        <div className="word-range">
          <label>
            开始秒数
            <input
              type="number"
              min={range.min}
              max={Math.min(end, range.end)}
              step="0.01"
              value={start}
              onChange={(e) => {
                stop.current()
                left(e.target.valueAsNumber)
              }}
            />
          </label>
          <label>
            结束秒数
            <input
              type="number"
              min={Math.max(start, range.start)}
              max={range.max}
              step="0.01"
              value={end}
              onChange={(e) => {
                stop.current()
                right(e.target.valueAsNumber)
              }}
            />
          </label>
        </div>
        {message && <p role="alert">{message}</p>}
        <footer>
          {playing ? (
            <button onClick={() => stop.current()}>停止试听</button>
          ) : (
            <>
              <button className="secondary" disabled={!source} onClick={() => listen(false)}>
                试听所选
              </button>
              <button className="secondary" disabled={!source} onClick={() => listen(true)}>
                试听剪接
              </button>
            </>
          )}
          <div className="spacer" />
          <button onClick={close}>取消</button>
          <button className="primary" onClick={apply}>
            删除字词
          </button>
        </footer>
      </section>
    </Modal>
  )
}
