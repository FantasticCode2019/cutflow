import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  AudioLines,
  Check,
  Database,
  Film,
  Layers,
  Loader,
  Search,
  X,
} from 'lucide-react'
import type { Capability } from '../core/bridge'
import { editFps } from '../core/editClock'
import { mediaTerms, searchMedia, type MediaHit, type SearchSpan } from '../core/mediaSearch'
import { insertSearchResults } from '../core/searchEdit'
import type { Arrangement } from '../core/rearrange'
import type { Project, Timeline } from '../core/types'
import { Modal, stamp } from './common'
import { useMediaIndex } from './useMediaIndex'
import { SearchPreview } from './SearchPreview'
import { MediaCoverage } from './MediaCoverage'
import './mediaSearch.css'

type Props = {
  project: Project
  timeline: Timeline
  time: number
  initial: string
  currentId?: string
  caps: Capability
  close: () => void
  save?: (edit: Arrangement, action: string) => void
}
const filters = { all: '全部', shot: '镜头', speech: '台词' } as const
type Kind = keyof typeof filters
const keyOf = (h: MediaHit) => JSON.stringify([h.assetId, h.start, h.end, h.shot, h.speech, h.speaker])
const pageSize = 60

export function MediaSearch({ project, timeline, time, initial, currentId, caps, close, save }: Props) {
  const model = useMediaIndex(project)
  const { index, videos, busy, error, warn, note } = model
  const [query, write] = useState(initial)
  const [muted, mute] = useState(false)
  const q = useDeferredValue(query.trim())
  const reference = useMemo(
    () => new Map(project.assets.map((a, i) => [a.id, '@' + (i + 1)])),
    [project.assets],
  )
  const pattern = useMemo(() => {
    // Only segmented words, never user-supplied expressions.
    const words = mediaTerms(q)
      .filter((w) => /^[\p{L}\p{N}\p{M}]+$/u.test(w))
      .sort((a, b) => b.length - a.length)
    return words.length ? new RegExp('(' + words.slice(0, 40).join('|') + ')', 'iu') : undefined
  }, [q])
  function highlight(text: string) {
    return pattern && !selectedOnly
      ? text.split(pattern).map((s, i) => (i % 2 ? <mark key={i}>{s}</mark> : s))
      : text
  }
  const [kind, filter] = useState<Kind>('all')
  const [scope, scopeTo] = useState('')
  const [manage, showCoverage] = useState(false)
  const [selectedOnly, review] = useState(false)
  const [selection, select] = useState<MediaHit[]>([])
  const [edits, edit] = useState(new Map<string, SearchSpan>())
  const [focused, focus] = useState<string>()
  const [limit, more] = useState(pageSize)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const byId = useMemo(() => new Map(videos.map((a) => [a.id, a])), [videos])
  const warnings = useMemo(() => new Map(index.map((r) => [r.assetId, r.error])), [index])
  const keys = useMemo(() => new Set(selection.map(keyOf)), [selection])
  const indexed = index.filter((r) => r.shots.length || r.speech.length).length
  const hits = useMemo(
    () => searchMedia(scope ? index.filter((r) => r.assetId === scope) : index, q, kind),
    [index, q, kind, scope],
  )
  const results = selectedOnly ? selection : hits
  const total = results.length
  const visible = results.slice(0, limit)
  const current = visible.find((h) => keyOf(h) === focused) ?? visible[0]
  const currentKey = current && keyOf(current)
  const asset = current && byId.get(current.assetId)
  const range = (hit: MediaHit) => edits.get(keyOf(hit)) ?? hit
  const picks = selection.length ? selection : current ? [current] : []
  const unavailable = (hit: MediaHit) =>
    byId.get(hit.assetId)?.offline ? '素材离线，请先重新连接原片' : warnings.get(hit.assetId)
  const reason = !save
    ? '请先切回成片再编辑'
    : project.trackLocks?.includes('video')
      ? '视频轨已锁定，请先解锁'
      : picks.map(unavailable).find(Boolean) ||
        (picks.some((h) => range(h).end - range(h).start < 1 / editFps(timeline.fps) - 1e-8)
          ? '选片不足一帧，请调整入点或出点'
          : undefined)
  const disabled = !!busy || !picks.length || !!reason || q !== query.trim()
  const sum = picks.reduce((s, h) => s + range(h).end - range(h).start, 0)
  useEffect(() => {
    if (!manage && !selectedOnly) input.current?.focus()
  }, [manage, selectedOnly])
  useEffect(() => {
    focus(undefined)
    more(pageSize)
    if (list.current) list.current.scrollTop = 0
  }, [q, kind, scope, selectedOnly])
  function toggle(h: MediaHit) {
    const id = keyOf(h)
    warn('')
    if (keys.has(id)) {
      if (selection.length === 1) review(false)
      select(selection.filter((entry) => keyOf(entry) !== id))
    } else select([...selection, h])
  }
  function move(from: number, to: number) {
    const next = selection.slice()
    next.splice(to, 0, ...next.splice(from, 1))
    select(next)
    focus(keyOf(next[to]))
    if (to >= limit) more(limit + pageSize)
  }
  function add(insert: boolean) {
    if (disabled || !save) return
    model.run('正在核对原片…', async (progress) => {
      const ids = [...new Set(picks.map((h) => h.assetId))]
      for (let i = 0; i < ids.length; i += 8) {
        const rows = await window.cutflow.mediaIndex(ids.slice(i, i + 8))
        progress()
        const invalid = rows.find((row) => row.error)
        if (invalid) throw Error(invalid.error)
      }
      const next = insertSearchResults(
        project,
        timeline,
        picks.map((h) => ({ ...h, ...range(h) })),
        insert ? time : undefined,
      )
      save(next, (insert ? '插入' : '追加') + picks.length + ' 个原片片段')
    })
  }
  return (
    <Modal title="跨素材搜索" close={close}>
      <div className="media-search">
        <div className="find-bar">
          <div className="find-query">
            <Search />
            <input
              ref={input}
              aria-label="搜索镜头和台词"
              maxLength={2000}
              value={query}
              placeholder="输入台词、画面描述或时间码…"
              onChange={(e) => {
                write(e.target.value)
                review(false)
                showCoverage(false)
                warn('')
              }}
            />
            {query && (
              <button
                aria-label="清空检索词"
                onClick={() => {
                  write('')
                  review(false)
                  showCoverage(false)
                  input.current?.focus()
                }}
              >
                <X />
              </button>
            )}
          </div>
          <div className="find-tabs" role="group" aria-label="结果类型">
            {(Object.keys(filters) as Kind[]).map((k) => (
              <button
                key={k}
                aria-pressed={!selectedOnly && !manage && kind === k}
                onClick={() => {
                  filter(k)
                  review(false)
                  showCoverage(false)
                }}
              >
                {filters[k]}
              </button>
            ))}
          </div>
          <select
            aria-label="检索来源"
            value={scope}
            onChange={(e) => {
              scopeTo(e.target.value)
              review(false)
              showCoverage(false)
            }}
          >
            <option value="">全部视频 · {videos.length}</option>
            {videos.map((v) => (
              <option key={v.id} value={v.id}>
                {reference.get(v.id)} · {v.name}
              </option>
            ))}
          </select>
          <button
            className="find-manage"
            aria-label="索引管理"
            aria-pressed={manage}
            title="查看每段素材的镜头和台词覆盖范围"
            onClick={() => {
              showCoverage(!manage)
              warn('')
            }}
          >
            <Database />
            {manage ? '返回搜索' : '索引管理'}
            <span>
              {indexed}/{videos.length}
            </span>
          </button>
        </div>
        {manage ? (
          <MediaCoverage
            caps={caps}
            model={model}
            current={asset?.id ?? (scope || currentId)}
            choose={(id) => {
              scopeTo(id)
              filter('all')
              write('')
              review(false)
              showCoverage(false)
            }}
          />
        ) : (
          <>
            <div className="find-list">
              <div className="find-toolbar">
                <span>
                  {selectedOnly ? '选片顺序' : q ? '匹配结果' : '索引内容'} · {total}
                </span>
                <button
                  aria-pressed={selectedOnly}
                  disabled={!selection.length}
                  onClick={() => review(!selectedOnly)}
                >
                  <Layers />
                  {selectedOnly ? '返回结果' : '已选 ' + selection.length}
                </button>
              </div>
              <div
                className="find-scroll"
                ref={list}
                onScroll={(e) => {
                  const el = e.currentTarget
                  if (el.scrollHeight - el.scrollTop - el.clientHeight < 300 && limit < total)
                    more(limit + pageSize)
                }}
              >
                {visible.map((hit, i) => {
                  const key = keyOf(hit)
                  const video = byId.get(hit.assetId)!
                  const chosen = keys.has(key)
                  const span = range(hit)
                  return (
                    <div className="find-item" key={key} data-active={key === currentKey}>
                      <button
                        className="find-toggle"
                        aria-label={(chosen ? '取消选择' : '选择') + '第 ' + (i + 1) + ' 条'}
                        aria-pressed={chosen}
                        disabled={!chosen && !!unavailable(hit)}
                        onClick={() => toggle(hit)}
                      >
                        {chosen && <Check />}
                      </button>
                      <button
                        className="find-hit"
                        aria-pressed={key === currentKey}
                        onClick={() => {
                          focus(key)
                          warn('')
                        }}
                      >
                        <span>
                          <span title={video.name}>
                            {reference.get(video.id)} · {video.name}
                          </span>
                          <time>
                            {stamp(span.start)} – {stamp(span.end)}
                          </time>
                        </span>
                        {hit.speech && (
                          <span className="find-speech">
                            <AudioLines />
                            <span>
                              {hit.speaker ? highlight(hit.speaker + ' · ') : ''}
                              {highlight(hit.speech)}
                            </span>
                          </span>
                        )}
                        {hit.shot && (
                          <span className="find-shot">
                            <Film />
                            <span>{highlight(hit.shot)}</span>
                          </span>
                        )}
                        {unavailable(hit) && <small>{unavailable(hit)}</small>}
                      </button>
                      {selectedOnly && (
                        <div className="find-order">
                          <button disabled={!i} aria-label="上移" onClick={() => move(i, i - 1)}>
                            <ArrowUp />
                          </button>
                          <button
                            disabled={i === selection.length - 1}
                            aria-label="下移"
                            onClick={() => move(i, i + 1)}
                          >
                            <ArrowDown />
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
                {total > limit && (
                  <button className="find-more" onClick={() => more(limit + pageSize)}>
                    加载更多
                  </button>
                )}
                {!total && (
                  <div className="find-empty">
                    {busy
                      ? '正在读取索引…'
                      : indexed
                        ? '没有匹配结果，试试更短的关键词或其他来源。'
                        : '还没有可搜索的镜头或台词。'}
                  </div>
                )}
              </div>
            </div>
            {current && asset && !unavailable(current) ? (
              <SearchPreview
                key={currentKey}
                asset={asset}
                hit={current}
                muted={muted}
                mute={mute}
                range={range(current)}
                trim={(v) => {
                  warn('')
                  edit(new Map(edits).set(currentKey, v))
                }}
              />
            ) : (
              <div className="find-guide">
                <Search />
                <h3>{current ? '原片暂不可用' : indexed ? '试试组合搜索' : '从素材中找到需要的片段'}</h3>
                <p>
                  {current
                    ? unavailable(current)
                    : indexed
                      ? '例如「讲到登录时展示设置界面」，或用「00:12 登录」查找某一时刻的内容。'
                      : '已有逐字稿、字幕和镜头描述会自动列出。打开索引管理，为没有文字的视频识别台词或生成镜头描述。'}
                </p>
                <button className="secondary" onClick={() => showCoverage(true)}>
                  <Database />
                  查看索引覆盖
                </button>
              </div>
            )}
          </>
        )}
        <footer>
          <div className="find-notice" role={error ? 'alert' : 'status'}>
            {busy ? (
              <>
                <Loader className="spin" />
                {busy}
                <button onClick={model.stop}>停止</button>
              </>
            ) : (
              error ||
              (!manage && reason) ||
              (manage && note) ||
              (manage
                ? '搜索只读取本地索引。远程分析前会请求确认。'
                : selection.length
                  ? '将按选片顺序加入 ' + selection.length + ' 段，共 ' + sum.toFixed(2) + ' 秒。'
                  : '按原片时间检索，结果含字幕或未使用的内容。仅加入原片音画。')
            )}
          </div>
          {manage ? (
            <button className="primary" onClick={() => showCoverage(false)}>
              查看搜索结果
            </button>
          ) : (
            <>
              {!!selection.length && (
                <button
                  onClick={() => {
                    select([])
                    review(false)
                  }}
                >
                  清空选片
                </button>
              )}
              <button
                disabled={disabled || !timeline.duration}
                className="secondary"
                onClick={() => add(true)}
                title={'插入到成片 ' + stamp(time)}
              >
                插入播放头
              </button>
              <button className="primary" disabled={disabled} onClick={() => add(false)}>
                追加到主轨{selection.length ? ' · ' + selection.length : ''}
              </button>
            </>
          )}
        </footer>
      </div>
    </Modal>
  )
}
