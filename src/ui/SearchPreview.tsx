import { useEffect, useRef, useState } from 'react'
import { Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react'
import type { Asset } from '../core/types'
import type { MediaHit, SearchSpan } from '../core/mediaSearch'
import { stamp } from './common'

type Props = {
  asset: Asset
  hit: MediaHit
  range: SearchSpan
  muted: boolean
  mute: (v: boolean) => void
  trim: (value: SearchSpan) => void
}

export function SearchPreview({ asset, hit, range, trim, muted, mute }: Props) {
  const player = useRef<HTMLVideoElement>(null)
  const [playing, play] = useState(false)
  const [failed, fail] = useState(false)
  const [at, tick] = useState(range.start)
  useEffect(() => {
    const el = player.current!
    el.currentTime = range.start
    return () => el.pause()
  }, [range.start])
  useEffect(() => {
    if (!playing) return
    const el = player.current!
    let request = 0
    function check() {
      if (el.ended || el.currentTime >= range.end) {
        el.pause()
        el.currentTime = range.start
        tick(range.start)
      } else if (!el.paused) {
        tick(el.currentTime)
        request = requestAnimationFrame(check)
      }
    }
    request = requestAnimationFrame(check)
    return () => cancelAnimationFrame(request)
  }, [playing, range])
  function toggle() {
    const el = player.current!
    if (!el.paused) return el.pause()
    if (el.currentTime < range.start || el.currentTime >= range.end - 0.001) el.currentTime = range.start
    void el.play().catch((e) => {
      if (e.name !== 'AbortError') fail(true)
    })
  }
  function seek(value: number) {
    const el = player.current!
    el.pause()
    el.currentTime = value
    tick(value)
  }
  const changed = range.start !== hit.start || range.end !== hit.end
  return (
    <div className="source-viewer">
      <div className="source-picture">
        <video
          ref={player}
          src={asset.url}
          aria-label="搜索结果原片"
          playsInline
          muted={muted}
          preload="auto"
          onLoadedMetadata={(e) => {
            e.currentTarget.currentTime = range.start
            tick(range.start)
          }}
          onSeeked={(e) => tick(e.currentTarget.currentTime)}
          onPlay={() => play(true)}
          onPause={() => play(false)}
          onEnded={() => seek(range.start)}
          onError={() => fail(true)}
          onClick={toggle}
        />
        {failed && <span role="alert">原片无法播放，请检查素材格式或文件连接。</span>}
      </div>
      <div className="source-transport">
        <button disabled={failed} aria-label={playing ? '暂停原片' : '播放原片'} onClick={toggle}>
          {playing ? <Pause /> : <Play />}
        </button>
        <time>{stamp(at)}</time>
        <div className="source-scrub">
          <div
            style={{
              left: (range.start / asset.duration) * 100 + '%',
              width: ((range.end - range.start) / asset.duration) * 100 + '%',
            }}
          />
          <input
            type="range"
            min="0"
            max={asset.duration}
            value={at}
            step="0.001"
            aria-label="原片播放位置"
            onChange={(e) => seek(+e.target.value)}
          />
        </div>
        <time>{stamp(asset.duration)}</time>
        <button
          aria-label={muted ? '打开原声' : '静音原声'}
          disabled={!asset.hasAudio}
          onClick={() => mute(!muted)}
        >
          {muted || !asset.hasAudio ? <VolumeX /> : <Volume2 />}
        </button>
      </div>
      <div className="source-trims">
        <button
          disabled={at >= range.end - 1e-5 || failed}
          title="将当前位置设为原片入点"
          onClick={() => {
            seek(at)
            trim({ ...range, start: at })
          }}
        >
          设入点
        </button>
        <time>
          {stamp(range.start)} – {stamp(range.end)}
        </time>
        <button
          disabled={at <= range.start + 1e-5 || failed}
          title="将当前位置设为原片出点"
          onClick={() => {
            seek(at)
            trim({ ...range, end: at })
          }}
        >
          设出点
        </button>
        <button
          aria-label="还原命中范围"
          disabled={!changed}
          onClick={() => {
            seek(hit.start)
            trim({ start: hit.start, end: hit.end })
          }}
        >
          <RotateCcw />
        </button>
        <span className="spacer" />
        <span>{(range.end - range.start).toFixed(2)} 秒</span>
      </div>
      <div className="source-details">
        <div title={asset.name}>
          {asset.name}
          {!asset.hasAudio && ' · 无原声'}
        </div>
        {hit.speech && (
          <div>
            <b>{hit.speaker || '台词'}</b>
            {hit.speech}
          </div>
        )}
        {hit.shot && (
          <div>
            <b>镜头</b>
            {hit.shot}
          </div>
        )}
      </div>
    </div>
  )
}
