import { useEffect, useRef, useState } from 'react'
import { CircleCheck, CircleAlert, FileVideo, ListChecks, LoaderCircle, ScanLine } from 'lucide-react'
import {
  qualityThresholds as limits,
  maxIssuesPerKind,
  type QualityAction,
  type QualityDetail,
  type QualityRow,
} from '../core/quality'
import { stamp } from './common'
import './quality.css'

const names = { black: '黑场', freeze: '画面冻结', silence: '长静音', peak: '音频峰值' }
const active = (row: QualityRow) => row.status === 'running' || row.status === 'waiting'
const message = (error: unknown) =>
  error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : '质检操作失败'
function label(row: QualityRow) {
  if (row.status === 'running') return '检测中 ' + Math.round(row.progress * 100) + '%'
  if (row.status === 'waiting') return '等待检测'
  if (row.status === 'cancelled') return '已取消'
  if (row.status === 'failed') return '检测失败'
  if (row.review) return row.pending ? row.pending + ' 处待复核' : '报告有截断'
  return '无需复核'
}

function Review({ row, refresh }: { row: QualityRow; refresh: () => void }) {
  const [data, setData] = useState<QualityDetail>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [focus, setFocus] = useState(-1)
  const [unplayable, setUnplayable] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    let current = true
    window.cutflow.qualityDetail(row.id).then(
      (detail) => current && setData(detail),
      (e) => current && setError(message(e)),
    )
    return () => {
      current = false
    }
  }, [row.id])

  async function mark(index: number, intentional: boolean) {
    if (!data || saving) return
    setSaving(true)
    setError('')
    try {
      const report = await window.cutflow.qualityMark(row.id, index, intentional)
      setData({ ...data, report })
      refresh()
    } catch (e) {
      setError(message(e))
    } finally {
      setSaving(false)
    }
  }

  if (!data) return <p role="status">{error || '正在读取报告…'}</p>
  const { issues, duration, hasAudio, truncated } = data.report
  const confirmed = issues.filter((i) => i.intentional).length
  function locate(index: number) {
    setFocus(index)
    const player = video.current
    if (!player) return
    player.pause()
    if (player.readyState >= 1) player.currentTime = issues[index].start
  }
  return (
    <>
      <video
        ref={video}
        src={data.url}
        controls
        preload="metadata"
        aria-label="成片质检预览"
        onLoadedMetadata={(e) => {
          if (focus >= 0) e.currentTarget.currentTime = issues[focus].start
        }}
        onError={() => setUnplayable(true)}
      />
      {unplayable && <small role="alert">成片已变化或当前编码无法预览，请确认文件后重新选择。</small>}
      <div className="qc-summary">
        <strong>{stamp(duration)}</strong>
        <span>{hasAudio ? '含音轨' : '无音轨，已跳过声音检测'}</span>
        {confirmed > 0 && <span>已确认 {confirmed} 处</span>}
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {truncated && <small role="alert">问题较多，每类仅保留前 {maxIssuesPerKind} 处。请分段复核。</small>}
      {issues.length ? (
        <ol className="qc-issues" aria-label="质检时间码">
          {issues.map((issue, i) => {
            const label = names[issue.kind]
            const time = stamp(issue.start) + ' – ' + stamp(issue.end)
            return (
              <li key={i} data-marked={!!issue.intentional}>
                <button
                  type="button"
                  className="qc-time"
                  aria-pressed={focus === i}
                  title={'定位到 ' + time}
                  onClick={() => locate(i)}
                >
                  <span>{time}</span>
                  <b>
                    {label}
                    {issue.peakDb !== undefined && ' · ' + issue.peakDb.toFixed(1) + ' dBFS'}
                  </b>
                </button>
                {(issue.kind === 'black' || issue.kind === 'silence') && (
                  <button
                    type="button"
                    className="qc-mark"
                    disabled={saving}
                    onClick={() => mark(i, !issue.intentional)}
                  >
                    {issue.intentional
                      ? '撤销确认'
                      : '确认为刻意' + (issue.kind === 'black' ? '黑场' : '静音')}
                  </button>
                )}
              </li>
            )
          })}
        </ol>
      ) : (
        <div className="qc-clean">
          <CircleCheck />
          未检测到超出阈值的片段
        </div>
      )}
    </>
  )
}

export function QualityPanel({ target, reset }: { target?: string; reset: () => void }) {
  // The flat export returns its adjacent recipe, not the rendered movie.
  const output = target?.replace(/\.([a-f0-9]{8})\.json$/i, '')
  const [rows, setRows] = useState<QualityRow[]>([])
  const [only, setOnly] = useState(false)
  const [selected, select] = useState<string>()
  const [error, setError] = useState('')
  const [pending, lock] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const refresh = () => setAttempt((i) => i + 1)
  useEffect(() => {
    let stopped = false,
      timer: number
    async function read() {
      try {
        const items = await window.cutflow.qualityList()
        if (!stopped)
          setRows((previous) => {
            // A static batch can have hundreds of finished reports. Only repaint
            // when a job progresses, changes state, or its confirmations change.
            const same =
              items.length === previous.length &&
              items.every((row, index) => {
                const old = previous[index]
                return (
                  old.id === row.id &&
                  old.status === row.status &&
                  old.progress === row.progress &&
                  old.pending === row.pending &&
                  old.review === row.review
                )
              })
            return same ? previous : items
          })
      } catch (e) {
        if (!stopped) setError(message(e))
      }
      if (!stopped) timer = window.setTimeout(read, 850)
    }
    void read()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [attempt])
  async function action(kind: QualityAction | 'pick', id?: string) {
    if (pending) return
    setError('')
    lock(true)
    try {
      if (kind === 'pick') {
        const ids = await window.cutflow.qualityPick()
        if (ids.length) {
          reset()
          setOnly(false)
          select(ids[0])
        }
      } else {
        await window.cutflow.qualityAction(kind, id)
        if (kind === 'clear' || (id === selected && kind !== 'cancel')) select(undefined)
      }
      refresh()
    } catch (e) {
      setError(message(e))
    } finally {
      lock(false)
    }
  }
  const files = output
    ? rows.filter(
        (r) =>
          r.path === output ||
          r.path.slice(0, Math.max(r.path.lastIndexOf('/'), r.path.lastIndexOf('\\'))) === output,
      )
    : rows
  const review = files.filter((r) => r.review)
  const shown = only ? review : files
  const row = shown.find((r) => r.id === selected) ?? shown[0]
  useEffect(() => {
    if (row && !selected) select(row.id)
  }, [row?.id, selected])
  return (
    <>
      <div className="qc-tools">
        <button type="button" className="primary" disabled={pending} onClick={() => action('pick')}>
          <FileVideo />
          选择成片
        </button>
        <button type="button" aria-pressed={!only} onClick={() => setOnly(false)}>
          {target ? '本次导出' : '全部'} {files.length}
        </button>
        <button type="button" aria-pressed={only} onClick={() => setOnly(true)}>
          <ListChecks />
          待复核 {review.length}
        </button>
        {target ? (
          <button
            type="button"
            onClick={() => {
              reset()
              setOnly(false)
            }}
          >
            查看所有任务
          </button>
        ) : (
          <button
            type="button"
            disabled={pending || !rows.some((r) => !active(r))}
            onClick={() => action('clear')}
            title="保留文件与已确认标记"
          >
            清除已结束
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {row ? (
        <div className="qc-content">
          <div className="qc-files" role="group" aria-label="质检文件">
            {shown.map((r) => {
              const Status = active(r)
                ? LoaderCircle
                : r.review
                  ? CircleAlert
                  : r.status === 'cancelled'
                    ? FileVideo
                    : CircleCheck
              return (
                <button
                  type="button"
                  key={r.id}
                  data-state={r.status}
                  title={r.path}
                  aria-pressed={r.id === row.id}
                  onClick={() => select(r.id)}
                >
                  <Status className={r.status === 'running' ? 'spin' : ''} />
                  <span>
                    <b>{r.name}</b>
                    <small data-review={r.review}>{label(r)}</small>
                  </span>
                </button>
              )
            })}
          </div>
          <div className="qc-report">
            <div className="qc-header">
              <strong title={row.path}>{row.name}</strong>
              {active(row) ? (
                <button disabled={pending} onClick={() => action('cancel', row.id)}>
                  取消检测
                </button>
              ) : (
                <>
                  {row.status !== 'done' && (
                    <button disabled={pending} onClick={() => action('retry', row.id)}>
                      重试
                    </button>
                  )}
                  <button disabled={pending} onClick={() => action('remove', row.id)}>
                    移除记录
                  </button>
                </>
              )}
            </div>
            {row.status === 'done' ? (
              <Review key={row.id} row={row} refresh={refresh} />
            ) : (
              <div className="qc-empty">
                <ScanLine />
                <strong>{label(row)}</strong>
                {row.error && <p className="error">{row.error}</p>}
                {active(row) && <progress max="1" value={row.progress} />}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="qc-empty">
          <ScanLine />
          <strong>
            {only ? '暂无待复核的成片' : target ? '当前任务没有质检记录' : '选择 MP4 视频，检查画面和声音'}
          </strong>
          <small>
            {only
              ? '切回文件列表可查看已确认的片段。'
              : target
                ? '可重新选择已导出的 MP4 进行质检。'
                : '支持一次选择多个文件，也可以在导出时勾选自动质检。'}
          </small>
        </div>
      )}
      <div className="qc-foot">
        黑场 ≥ {limits.black} 秒 · 冻结 ≥ {limits.freeze} 秒 · 静音 ≤ {limits.silenceDb} dBFS，持续 ≥{' '}
        {limits.silence} 秒 · 采样峰值 ≥ {limits.peak} dBFS
        <br />
        点击时间码可定位到成片。关闭面板后继续检测，退出应用后需重新选择文件。确认标记保存在本机。
      </div>
    </>
  )
}
