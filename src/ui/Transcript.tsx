import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  Captions,
  Check,
  FileText,
  Languages,
  Mic,
  Pencil,
  RotateCcw,
  Scissors,
  Search,
  Users,
  X,
} from 'lucide-react'
import type { Project, Cue, Operation, Timeline } from '../core/types'
import type { Capability } from '../core/bridge'
import type { TranscriptionScope } from '../core/transcriptionScope'
import { outputSpan, toSource } from '../core/timeline'
import { playbackIndex } from '../core/playbackIndex'
import { captionOps, fillerCues, suggestHighlights } from '../core/transcript'
import { visibleCues } from '../core/captionTranslation'
import { WordEditor } from './WordEditor'
import { selectLines } from '../core/scriptEdits'
import { Icon, Transport, stamp } from './common'
import './transcript.css'

export type Language = 'auto' | 'zh' | 'en'
type Props = {
  project: Project
  original: boolean
  timeline: Timeline
  clock: Transport
  caps: Capability
  busy: string
  load: (source: Language | 'file', scope?: TranscriptionScope) => void
  selection?: readonly [number, number]
  speakers: (ids: string[]) => void
  bilingual: () => void
  seek: (cue: Cue) => void
  edit: (op: Operation) => void
  commit: (change: Partial<Project>, action: string) => Timeline | undefined
  notify: (message: string) => void
  help: () => void
  initial?: { type: 'fillers' | 'highlights'; seconds?: number }
}
export function Transcript({
  project: p,
  timeline: t,
  original,
  clock,
  caps,
  busy,
  load,
  selection,
  speakers,
  bilingual,
  seek,
  edit,
  commit,
  notify,
  help,
  initial,
}: Props) {
  const [wordCue, openWords] = useState<Cue>()
  const [thinking, think] = useState(false)
  const active = useRef<symbol | undefined>(undefined)
  useEffect(() => {
    think(false)
    return () => {
      if (active.current) {
        active.current = undefined
        window.cutflow.cancel('intelligence')
      }
    }
  }, [p])
  const [lang, language] = useState<Language>('auto')
  const remote = caps.asr === 'remote'
  const [choice, setScope] = useState<TranscriptionScope['scope']>()
  // Keep the existing local sequence default. Never carry a broader choice
  // across a switch to a network service.
  useEffect(() => setScope(undefined), [caps.asr])
  const scope = choice ?? (remote ? 'output' : 'full')
  const missingSelection = !!caps.asr && scope === 'selection' && !selection
  function recognize() {
    if (!caps.asr) return help()
    if (!remote && scope === 'full') return load(lang)
    if (scope === 'selection') {
      if (!selection) return notify('请在成片时间线上拖选要识别的范围')
      return load(lang, { scope, start: selection[0], end: selection[1] })
    }
    load(lang, { scope })
  }
  const [query, search] = useState('')
  const [speaker, filter] = useState('')
  const [budget, limit] = useState(60)
  const [ids, choose] = useState<Set<string>>(() => new Set())
  const cues = p.transcript ?? []
  const names = useMemo(() => new Set(cues.map((c) => c.speaker)), [cues])
  // Prefix actual names to make the unlabelled filter unambiguous.
  const selectedName = speaker && names.has(speaker.slice(1) || undefined) ? speaker : ''
  const rows = useRef<HTMLDivElement>(null)
  const mapped = useMemo(
    () => new Map(p.operations.filter((o) => o.cueId && o.kind === 'caption').map((o) => [o.cueId, o])),
    [p],
  )
  const cuts = useMemo(
    () =>
      new Map(
        p.operations
          .filter((o) => o.cueId && o.kind === 'cut' && o.status === 'applied')
          .map((o) => [o.cueId, o]),
      ),
    [p],
  )
  const visible = (cue: Cue) => outputSpan(t, cue.start, cue.end).duration > 0.001
  const usable = cues.filter(visible)
  const chosen = usable.filter((c) => ids.has(c.id))
  const present = cues.filter(
    (c) =>
      (!selectedName || selectedName === ':' + (c.speaker ?? '')) &&
      c.text.toLowerCase().includes(query.toLowerCase()),
  )
  async function suggest(kind: 'fillers' | 'highlights', seconds = budget) {
    if (active.current) return
    let found: Cue[]
    if (caps.llm) {
      const lines = visibleCues(p, t)
      if (!lines.length) return notify('没有可发送的完整语句')
      if (!Number.isFinite(seconds) || seconds <= 0) return notify('请输入有效的目标时长')
      const token = Symbol()
      active.current = token
      think(true)
      try {
        const input = lines.map((c, id) => ({
          id,
          text: c.text,
          duration: outputSpan(t, c.start, c.end).duration,
        }))
        const reply = (await window.cutflow.intelligence('retakes', {
          mode: kind,
          seconds,
          lines: input,
        })) as { ids?: unknown }
        if (active.current !== token || !reply) return
        const ids = reply.ids
        if (
          !Array.isArray(ids) ||
          ids.some((id) => !Number.isSafeInteger(id) || !lines[id]) ||
          new Set(ids).size !== ids.length
        )
          throw Error('模型返回了无效的语句编号')
        const picks = new Set(ids)
        found = lines.filter((_, index) => picks.has(index))
        if (kind === 'highlights' && ids.reduce((sum, id) => sum + input[id].duration, 0) > seconds + 0.001)
          throw Error('模型选择超出时长预算，请调整后再试')
      } catch (error) {
        if (active.current === token) notify((error as Error).message)
        return
      } finally {
        if (active.current === token) {
          active.current = undefined
          think(false)
        }
      }
    } else found = kind === 'fillers' ? fillerCues(usable) : suggestHighlights(usable, t, seconds)
    choose(new Set(found.map((c) => c.id)))
    search('')
    filter('')
    notify(
      !found.length
        ? kind === 'fillers'
          ? '没有发现独立的口头禅或紧邻的重复句'
          : '预算内没有合适的完整句段'
        : kind === 'fillers'
          ? '已选中 ' + found.length + ' 处候选，请试听后决定是否删除'
          : '已选中 ' + found.length + ' 个完整句段，点击「仅保留」生成精简版',
    )
  }
  useEffect(() => {
    if (initial) {
      if (initial.seconds) limit(initial.seconds)
      suggest(initial.type, initial.seconds)
    }
  }, [initial])
  useEffect(() => {
    // A playhead update only touches the active row, not the entire transcript.
    if (!rows.current) return
    const nodes = [...rows.current.querySelectorAll<HTMLElement>('.line')]
    const speakingAt = playbackIndex(present, 'first')
    let last = -1
    const off = clock.subscribe((time) => {
      const raw = original ? time : toSource(t, time)
      const current = speakingAt(raw)
      if (last === current) return
      nodes[last]?.classList.remove('speaking')
      nodes[current]?.classList.add('speaking')
      last = current
    })
    return () => {
      off()
      nodes[last]?.classList.remove('speaking')
    }
  }, [t, query, selectedName, p, clock, original, ids])
  function cut(keep: boolean) {
    try {
      const steps = selectLines(p, chosen, keep)
      commit({ operations: [...p.operations, ...steps] }, (keep ? '仅保留' : '删除') + chosen.length + ' 句')
      choose(new Set())
    } catch (err) {
      notify((err as Error).message)
    }
  }
  async function exportText() {
    try {
      if (await window.cutflow.exportSrt(p)) notify('已导出成片字幕')
    } catch (e) {
      notify((e as Error).message)
    }
  }
  return (
    <div className="transcript">
      {caps.asr && (
        <label className="transcription-scope">
          <span>转录范围</span>
          <select
            aria-label="转录范围"
            value={scope}
            disabled={!!busy}
            onChange={(e) => setScope(e.target.value as TranscriptionScope['scope'])}
          >
            <option value="output">仅成片</option>
            <option value="selection">仅选区</option>
            <option value="full">{remote ? '原片整轨' : '原片序列'}</option>
          </select>
          <small>
            {scope === 'selection'
              ? selection
                ? stamp(selection[0]) + ' – ' + stamp(selection[1])
                : '请在成片中拖选'
              : scope === 'full'
                ? '含已剪掉的原声'
                : '跳过剪掉和静音片段'}
          </small>
        </label>
      )}
      <div className="transcription-actions">
        <select value={lang} aria-label="识别语言" onChange={(e) => language(e.target.value as Language)}>
          <option value="auto">自动</option>
          <option value="zh">中文</option>
          <option value="en">英语</option>
        </select>
        <button
          className="secondary"
          title={caps.asr === 'remote' ? '语音服务转录' : '本地 Whisper 转录'}
          disabled={!!busy || !t.sourceDuration || missingSelection}
          onClick={recognize}
        >
          <Mic />
          {!caps.asr ? '配置识别' : cues.length ? '重新识别' : '识别字幕'}
        </button>
        <Icon title="导入 SRT / VTT" disabled={!!busy || !t.sourceDuration} onClick={() => load('file')}>
          <FileText />
        </Icon>
        <Icon title="导出成片 SRT" disabled={!t.captions.length} onClick={exportText}>
          <ArrowDownToLine />
        </Icon>
      </div>
      {!cues.length ? (
        <div className="transcript-empty">
          <Captions />
          <h2>按语句剪辑视频</h2>
          <p>
            {!t.sourceDuration
              ? '先导入一段有原声的视频。'
              : caps.asr === 'local'
                ? '用本地 Whisper 识别语音，按时间生成字幕。'
                : caps.asr === 'remote'
                  ? '使用配置的语音服务生成带时间码的字幕。'
                  : '配置语音识别，或导入现有字幕。'}
          </p>
          <button className="secondary" disabled={!!busy || !t.sourceDuration} onClick={() => load('file')}>
            导入 SRT / VTT
          </button>
        </div>
      ) : (
        <>
          <div className="search">
            <Search />
            <input placeholder="搜索逐字稿" value={query} onChange={(e) => search(e.target.value)} />
            {query && (
              <Icon title="清除搜索" onClick={() => search('')}>
                <X />
              </Icon>
            )}
          </div>
          <div className="transcription-actions transcript-tools">
            <button
              title="区分或标注说话人"
              disabled={!!busy}
              onClick={() => speakers(chosen.map((c) => c.id))}
            >
              <Users />
              说话人
            </button>
            {(names.size > 1 || !names.has(undefined)) && (
              <select
                aria-label="筛选说话人"
                value={selectedName}
                onChange={(e) => {
                  filter(e.target.value)
                  choose(new Set())
                }}
              >
                <option value="">全部</option>
                {[...names].map((name) => (
                  <option key={name ?? ''} value={':' + (name ?? '')}>
                    {name ?? '未标注'}
                  </option>
                ))}
              </select>
            )}
            <button onClick={bilingual} disabled={!!busy}>
              <Languages />
              双语字幕
            </button>
          </div>
          <div className="transcription-actions hints">
            {thinking ? (
              <button
                onClick={() => {
                  active.current = undefined
                  window.cutflow.cancel('intelligence')
                  think(false)
                }}
              >
                取消模型分析
              </button>
            ) : (
              <>
                <button title="选中口头禅和紧邻的重复句" onClick={() => suggest('fillers')}>
                  查口误
                </button>
                <button title="按文本和时长推荐完整句段" onClick={() => suggest('highlights')}>
                  提取重点
                </button>
              </>
            )}
            <input
              type="number"
              aria-label="精简时长"
              min={1}
              value={budget || ''}
              onChange={(e) => limit(+e.target.value)}
            />
            秒
          </div>
          {wordCue && cues.includes(wordCue) && (
            <WordEditor project={p} cue={wordCue} close={() => openWords(undefined)} commit={commit} />
          )}
          <div className="lines" ref={rows}>
            {!present.length && <small>没有匹配的语句</small>}
            {present.map((c) => {
              const gone = !visible(c),
                cut = cuts.get(c.id)
              return (
                <div className={'line' + (gone ? ' gone' : '') + (ids.has(c.id) ? ' marked' : '')} key={c.id}>
                  <input
                    type="checkbox"
                    aria-label={'选中 ' + c.text}
                    disabled={gone}
                    checked={!gone && ids.has(c.id)}
                    onChange={() => {
                      const next = new Set(ids)
                      next.has(c.id) ? next.delete(c.id) : next.add(c.id)
                      choose(next)
                    }}
                  />
                  <button className="line-text" onClick={() => seek(c)} title="定位到原片中对应的语句">
                    <small>
                      {stamp(c.start)}
                      {c.speaker && <b>{c.speaker}</b>}
                      {gone ? ' · 已移除' : ''}
                    </small>
                    <span>{c.text}</span>
                  </button>
                  {!gone && (
                    <Icon
                      title={c.words?.length ? '字词精剪' : '缺少字词时间，请使用整句剪辑'}
                      disabled={!c.words?.length || !!busy || original}
                      onClick={() => {
                        clock.pause()
                        openWords(c)
                      }}
                    >
                      <Scissors />
                    </Icon>
                  )}
                  {gone && cut ? (
                    <Icon
                      title="恢复语句"
                      onClick={() =>
                        commit({ operations: p.operations.filter((o) => o.id !== cut.id) }, '恢复语句')
                      }
                    >
                      <RotateCcw />
                    </Icon>
                  ) : (
                    <Icon title="修改语句和字幕" onClick={() => edit(mapped.get(c.id) ?? captionOps([c])[0])}>
                      <Pencil />
                    </Icon>
                  )}
                </div>
              )
            })}
          </div>
          <div className="line-footer">
            <small>
              已选 {chosen.length} / {cues.length} 句 · 原片时间
            </small>
            <button
              onClick={() =>
                choose(chosen.length ? new Set() : new Set(present.filter(visible).map((c) => c.id)))
              }
            >
              {chosen.length ? '清空' : '全选'}
            </button>
            <div>
              <button className="secondary" disabled={!chosen.length} onClick={() => cut(false)}>
                <Scissors />
                删除所选
              </button>
              <button className="primary" disabled={!chosen.length} onClick={() => cut(true)}>
                <Check />
                仅保留
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
