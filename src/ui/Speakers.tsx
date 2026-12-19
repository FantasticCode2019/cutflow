import { useRef, useState } from 'react'
import { Loader, AudioLines } from 'lucide-react'
import type { Cue, Project, Timeline } from '../core/types'
import { speakerName } from '../core/transcript'
import { labelFromRttm, maxRttmBytes } from '../core/speakerTurns'
import { Modal, stamp } from './common'
import './speakers.css'

type Props = {
  project: Project
  selection: string[]
  commit: (change: Pick<Project, 'transcript'>, action: string) => Timeline | undefined
  close: () => void
}

export function Speakers({ project, selection, commit, close }: Props) {
  const original = project.transcript!
  const [lines, setLines] = useState(original)
  const [working, setWorking] = useState<'' | 'stereo' | 'mixed' | 'rttm'>('')
  const upload = useRef<HTMLInputElement>(null)
  const [offset, setOffset] = useState(0)
  const pageSize = 4
  const busy = !!working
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
    if (working === 'mixed' || working === 'stereo') window.cutflow.cancel('assistant')
    close()
  }
  async function detect(source: 'mixed' | 'stereo' | File) {
    if (busy) return
    setWorking(typeof source === 'string' ? source : 'rttm')
    report('')
    try {
      let next: Cue[]
      if (typeof source === 'string')
        next = await window.cutflow.identifySpeakers({ ...project, transcript: lines }, source)
      else {
        if (source.size > maxRttmBytes) throw Error('请使用不超过 4 MB 的 UTF-8 RTTM 文件')
        const bytes = await source.arrayBuffer()
        if (closed.current) return
        let text: string
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        } catch {
          throw Error('请使用 UTF-8 编码的 RTTM 文件')
        }
        next = labelFromRttm(lines, text)
      }
      if (closed.current) return
      const added = next.filter((c, i) => c.speaker && !lines[i].speaker).length
      setLines(next)
      if (added)
        setOffset(Math.floor(next.findIndex((c, i) => c.speaker && !lines[i].speaker) / pageSize) * pageSize)
      report(
        added ? '新标注 ' + added + ' 句，请核对后应用。' : '未发现能明确区分的语句。可勾选语句后手动标注。',
      )
    } catch (error) {
      if (!closed.current)
        report((error as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      if (!closed.current) setWorking('')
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
        <div className="speaker-actions">
          <button className="secondary" disabled={busy || !groups.has('')} onClick={() => detect('mixed')}>
            {working === 'mixed' ? <Loader className="spin" /> : <AudioLines />}
            {working === 'mixed' ? '正在初分…' : '混合音轨初分'}
          </button>
          <button className="secondary" disabled={busy || !groups.has('')} onClick={() => detect('stereo')}>
            {working === 'stereo' && <Loader className="spin" />}
            {working === 'stereo' ? '正在分析声道…' : '按左右声道区分'}
          </button>
          <input
            hidden
            ref={upload}
            type="file"
            accept=".rttm"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void detect(file)
            }}
          />
          <button
            className="secondary"
            disabled={busy || !groups.has('')}
            onClick={() => upload.current?.click()}
          >
            导入 RTTM
          </button>
        </div>
        <p>
          仅在本机补标空白语句。混合音轨按音高和音色初分，每人至少需要两句，音色相近或同时发言时可能分错。分轨采访可选左右声道。RTTM
          时间应与原片序列一致。
        </p>
        <div className="speaker-groups">
          {[...groups].map(([speaker, count]) => (
            <button
              key={speaker}
              title={speaker ? '更名或合并 · ' + speaker : undefined}
              disabled={!speaker || busy}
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
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
              />
              <datalist id="speakers">
                {[...groups.keys()].filter(Boolean).map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>
            <button className="secondary" disabled={busy || (!!group && name.trim() === group)}>
              {name.trim() ? '标注' : '清除'}
            </button>
          </form>
        )}
        <div className="speaker-pager">
          <b>逐句核对</b>
          <div className="spacer" />
          <small>
            {offset + 1}–{Math.min(lines.length, offset + pageSize)} / {lines.length}
          </small>
          <button
            className="secondary"
            disabled={busy || !offset}
            onClick={() => setOffset(offset - pageSize)}
          >
            上一页
          </button>
          <button
            className="secondary"
            disabled={busy || offset + pageSize >= lines.length}
            onClick={() => setOffset(offset + pageSize)}
          >
            下一页
          </button>
        </div>
        {lines.slice(offset, offset + pageSize).map((cue, index) => (
          <label className="speaker-line" key={cue.id}>
            <small>{stamp(cue.start)}</small>
            <span title={cue.text}>{cue.text}</span>
            <select
              disabled={busy}
              aria-label={'第 ' + (offset + index + 1) + ' 句说话人'}
              value={cue.speaker ?? ''}
              onChange={(e) => {
                setLines(lines.with(offset + index, { ...cue, speaker: e.target.value || undefined }))
                choose('')
                setName('')
                report('')
              }}
            >
              <option value="">未标注</option>
              {[...groups.keys()].filter(Boolean).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        ))}
        {message && <p role="status">{message}</p>}
        <footer>
          <small>已改 {changed} 句 · 保留字幕文字</small>
          <div className="spacer" />
          <button
            disabled={!changed || busy}
            onClick={() => {
              setLines(original)
              choose('')
              setName('')
              report('')
            }}
          >
            还原
          </button>
          <button onClick={cancel}>取消</button>
          <button
            className="primary"
            disabled={!changed || busy}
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
