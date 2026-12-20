import { useState } from 'react'
import { AudioLines, Film, RefreshCw, ScanSearch } from 'lucide-react'
import type { Capability } from '../core/bridge'
import type { SearchIndex, SearchSpan } from '../core/mediaSearch'
import { scenePartSeconds } from '../core/scenes'
import { stamp } from './common'
import type { useMediaIndex } from './useMediaIndex'

function Coverage({ name, ranges, duration }: { name: string; ranges: SearchSpan[]; duration: number }) {
  const total = ranges.reduce((sum, s) => sum + s.end - s.start, 0)
  const percent = (total / duration) * 100
  const value = percent > 0 && percent < 1 ? '<1%' : percent < 100 - 1e-5 ? Math.floor(percent) + '%' : '100%'
  const summary = ranges.map((r) => stamp(r.start) + ' – ' + stamp(r.end)).join('、')
  return (
    <div className="coverage-row" title={summary || '尚未覆盖'}>
      <span>{name}</span>
      <div
        className="coverage-track"
        role="meter"
        aria-label={name + '覆盖率'}
        aria-valuenow={Math.min(100, Math.round(percent))}
      >
        {ranges.map((r, i) => (
          <i
            key={i}
            style={{
              left: (r.start / duration) * 100 + '%',
              width: ((r.end - r.start) / duration) * 100 + '%',
            }}
          />
        ))}
      </div>
      <time>{value}</time>
    </div>
  )
}
type Props = {
  model: ReturnType<typeof useMediaIndex>
  caps: Capability
  current?: string
  choose: (id: string) => void
}
function summary(row: SearchIndex, start: number, end: number) {
  function shown(ranges: SearchSpan[]) {
    return (
      ranges
        .filter((r) => r.start < end && r.end > start)
        .map((r) => stamp(Math.max(start, r.start)) + ' – ' + stamp(Math.min(end, r.end)))
        .join('、') || '无'
    )
  }
  return (
    <div className="coverage-spans">
      <div>镜头　{shown(row.shotRanges)}</div>
      <div>台词　{shown(row.speechRanges)}</div>
    </div>
  )
}
export function MediaCoverage({ model, caps, current, choose }: Props) {
  const { videos, index, busy, generate, refresh } = model
  const [selected, select] = useState(current)
  const [part, change] = useState(0)
  const active = videos.find((a) => a.id === selected) ?? videos[0]
  const rows = new Map(index.map((row) => [row.assetId, row]))
  if (!active) return <div>请先添加视频原片。</div>
  const parts = Math.ceil(active.duration / scenePartSeconds)
  const row = rows.get(active.id)
  const start = part * scenePartSeconds,
    end = Math.min(start + scenePartSeconds, active.duration)
  const invalid = !!busy || !!active.offline || !!row?.error
  return (
    <>
      <div className="find-list">
        <div className="find-toolbar">
          <span>{videos.length} 个视频原片</span>
          <button disabled={!!busy} onClick={refresh}>
            <RefreshCw />
            刷新索引
          </button>
        </div>
        <div className="find-scroll">
          {videos.map((asset) => {
            const r = rows.get(asset.id)
            return (
              <button
                key={asset.id}
                className="coverage-asset"
                aria-pressed={asset === active}
                disabled={!!busy}
                onClick={() => {
                  select(asset.id)
                  change(0)
                  model.warn('')
                }}
              >
                <span title={asset.name}>{asset.name}</span>
                <time>{stamp(asset.duration, false)}</time>
                {r?.error || asset.offline ? (
                  <small>{r?.error || '原片离线'}</small>
                ) : (
                  r && (
                    <>
                      <Coverage name="镜头" ranges={r.shotRanges} duration={asset.duration} />
                      <Coverage name="台词" ranges={r.speechRanges} duration={asset.duration} />
                    </>
                  )
                )}
              </button>
            )
          })}
        </div>
      </div>
      <div className="coverage-control">
        <div className="coverage-head">
          {active.poster ? <img src={active.poster} alt="" /> : <Film />}
          <div>
            <h3>{active.name}</h3>
            <span>
              {stamp(active.duration)} · {active.hasAudio ? '含原声' : '无音轨'}
            </span>
          </div>
        </div>
        <div className="coverage-buttons">
          <select
            aria-label="索引区间"
            disabled={!!busy}
            value={part}
            onChange={(e) => change(+e.target.value)}
          >
            {Array.from({ length: parts }, (_, i) => (
              <option key={i} value={i}>
                区间 {i + 1}　{stamp(i * scenePartSeconds, false)} –{' '}
                {stamp(Math.min(active.duration, (i + 1) * scenePartSeconds), false)}
              </option>
            ))}
          </select>
          <button onClick={() => choose(active.id)} disabled={!!busy}>
            <ScanSearch />
            查看该素材结果
          </button>
        </div>
        {row && summary(row, start, end)}
        <div className="coverage-item">
          <div>
            <h4>镜头描述</h4>
            <span>
              {caps.llm
                ? '经确认后发送所选原片的缩略图与时间给视觉模型。'
                : '在设置中心配置支持图片的模型后可建立镜头索引。'}
            </span>
          </div>
          <button disabled={invalid || !caps.llm} onClick={() => generate(active.id, part, 'shot')}>
            <Film />
            索引镜头
          </button>
        </div>
        <div className="coverage-item">
          <div>
            <h4>原片台词</h4>
            <span>
              {!active.hasAudio
                ? '此素材没有音轨。'
                : caps.asr === 'local'
                  ? '在本机识别原声，保留工程逐字稿和字幕。'
                  : caps.asr === 'remote'
                    ? '经确认后将所选原片音频发送给语音识别服务。'
                    : '请在设置中心启用本地或远程语音识别。'}
            </span>
          </div>
          <button
            disabled={invalid || !active.hasAudio || !caps.asr}
            onClick={() => generate(active.id, part, 'speech')}
          >
            <AudioLines />
            索引台词
          </button>
        </div>
        <p>
          按原片时间每 5 分钟分区。索引可能包含剪掉的内容，新增文字与时间码在本机缓存最多 7
          天，可在设置中清理。台词覆盖也计入当前工程的逐字稿和字幕。
        </p>
      </div>
    </>
  )
}
