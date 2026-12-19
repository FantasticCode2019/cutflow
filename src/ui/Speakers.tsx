import { useRef, useState } from 'react'
import { Loader, AudioLines } from 'lucide-react'
import type { Cue, Project, Timeline } from '../core/types'
import { speakerName } from '../core/transcript'
import { Modal } from './common'

type Props = {
  project: Project
  selection: string[]
  commit: (change: Pick<Project, 'transcript'>, action: string) => Timeline | undefined
  close: () => void
}

export function Speakers({ project, selection, commit, close }: Props) {
  const original = project.transcript!
  const [lines, setLines] = useState(original)
  const [working, setWorking] = useState(false)
  const [message, report] = useState('')
  const [name, setName] = useState('')
  const [group, choose] = useState('')
  const closed = useRef(false)
  const groups = new Map<string, number>()
  for (const c of lines) {
    const label = c.speaker ?? ''
    groups.set(label, (groups.get(label) ?? 0) + 1)
  }
  const changed = lines.reduce((n, c, i) => n + Number(c.speaker !== original[i].speaker), 0)
  function cancel() {
    closed.current = true
    if (working) window.cutflow.cancel('assistant')
    close()
  }
  async function detect() {
    setWorking(true)
    report('')
    try {
      const next = await window.cutflow.identifySpeakers({ ...project, transcript: lines })
      if (closed.current) return
      const added = next.filter((c, i) => c.speaker && !lines[i].speaker).length
      setLines(next)
      report(
        added ? '新标注 ' + added + ' 句，请核对后应用。' : '未发现能明确区分的语句。可勾选语句后手动标注。',
      )
    } catch (error) {
      if (!closed.current)
        report((error as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      if (!closed.current) setWorking(false)
    }
  }
  function label() {
    const speaker = speakerName(name)
    if (name.trim() && !speaker) return report('请输入 1 至 40 个字符的名称')
    const ids = new Set(selection)
    const selected = (c: Cue) => (group ? c.speaker === group : ids.has(c.id))
    setLines(lines.map((c) => (selected(c) ? { ...c, speaker } : c)))
    choose('')
    setName('')
    report('')
  }
  return (
    <Modal title="说话人" close={cancel}>
      <section className="speakers">
        <p>双人分轨采访可按左右声道标注。单声道、混合发言和已有标注的语句会跳过。只分析本机音轨。</p>
        <button className="secondary" disabled={working || !groups.has('')} onClick={detect}>
          {working ? <Loader className="spin" /> : <AudioLines />}
          {working ? '正在分析声道…' : '按左右声道区分'}
        </button>
        <div className="speaker-groups">
          {[...groups].map(([speaker, count]) => (
            <button
              key={speaker}
              title={speaker ? '更名或合并 · ' + speaker : undefined}
              disabled={!speaker || working}
              aria-pressed={!!speaker && group === speaker}
              onClick={() => {
                choose(speaker === group ? '' : speaker)
                setName(speaker === group ? '' : speaker)
              }}
            >
              <span>{speaker || '未标注'}</span> · {count}
            </button>
          ))}
        </div>
        <small>点名称可整组更名，改为同名即合并。也可回到逐字稿勾选语句再标注。</small>
        {(group || !!selection.length) && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              label()
            }}
          >
            <label>
              {group
                ? '更改「' + group + '」全部 ' + groups.get(group) + ' 句'
                : '标注已选 ' + selection.length + ' 句'}
              <input
                aria-label="说话人名称"
                maxLength={40}
                value={name}
                placeholder="输入名称，留空清除标注"
                list="speakers"
                disabled={working}
                onChange={(e) => setName(e.target.value)}
              />
              <datalist id="speakers">
                {[...groups.keys()].filter(Boolean).map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>
            <button className="secondary" disabled={working || (!!group && name.trim() === group)}>
              {name.trim() ? '标注' : '清除'}
            </button>
          </form>
        )}
        {message && <p role="status">{message}</p>}
        <footer>
          <small>已改 {changed} 句 · 保留字幕文字</small>
          <div className="spacer" />
          <button onClick={cancel}>取消</button>
          <button
            className="primary"
            disabled={!changed || working}
            onClick={() => {
              if (commit({ transcript: lines }, '标注说话人')) close()
            }}
          >
            应用标注
          </button>
        </footer>
      </section>
    </Modal>
  )
}
