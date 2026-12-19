import { useRef, useState } from 'react'
import { Play } from 'lucide-react'
import type { Asset, Music } from '../core/types'
import { scenePartSeconds } from '../core/scenes'
import { beatMoves, cutCandidates, quantize, type BeatMove } from '../core/creative'
import { musicPosition } from '../core/recordingPlayback'
import { stamp } from './common'
import type { Work } from './CreativeStudio'
import { publishBeats } from './BeatMarkers'

export function MusicStudio(props: Work) {
  const tracks = props.timeline.music.filter((m) => !m.detached)
  const [choice, choose] = useState(0)
  const [part, page] = useState(0)
  if (!tracks.length)
    return <p>请先添加背景音乐到时间线。可在助手里输入「添加背景音乐」，再为相邻镜头匹配切点。</p>
  const cue = tracks[choice]
  const assets = new Map(props.project.assets.map((a) => [a.id, a]))
  const parts = Math.ceil((cue.end - cue.start) / scenePartSeconds)
  return (
    <>
      <div className="creation-row">
        <select
          aria-label="选择配乐"
          value={choice}
          onChange={(e) => {
            choose(+e.target.value)
            page(0)
          }}
        >
          {tracks.map((m, i) => (
            <option key={m.id} value={i}>
              {assets.get(m.assetId)!.name} · {stamp(m.start)} – {stamp(m.end)}
            </option>
          ))}
        </select>
        {parts > 1 && (
          <select aria-label="配乐分析区间" value={part} onChange={(e) => page(+e.target.value)}>
            {Array.from({ length: parts }, (_, i) => (
              <option key={i} value={i}>
                {stamp(cue.start + i * scenePartSeconds)} –{' '}
                {stamp(Math.min(cue.end, cue.start + (i + 1) * scenePartSeconds))}
              </option>
            ))}
          </select>
        )}
      </div>
      <BeatWindow
        {...props}
        key={cue.id + ':' + part}
        cue={cue}
        asset={assets.get(cue.assetId)!}
        part={part}
      />
    </>
  )
}

function BeatWindow({
  project,
  timeline: t,
  cue,
  asset,
  part,
  apply,
  warn,
  run,
}: Work & { cue: Music; asset: Asset; part: number }) {
  const [beats, mark] = useState<number[]>()
  const [moves, setMoves] = useState<BeatMove[]>([])
  const [radius, limit] = useState(0.3)
  const start = cue.start + part * scenePartSeconds
  const length = Math.min(scenePartSeconds, cue.end - start)
  const audio = useRef<HTMLAudioElement>(null)
  const stop = useRef(0)
  const candidates = cutCandidates(t, beats ?? [], radius).filter(
    (c) => c.at >= start && c.at < start + length,
  )
  function scan() {
    run('正在本机检测音乐重音…', async (progress) => {
      const points = await window.cutflow.musicBeats(
        asset.id,
        musicPosition(cue, start, asset.duration),
        length,
      )
      progress()
      mark(points.map((at) => Math.round((at + start) * 1000) / 1000))
      publishBeats(asset, { offset: (cue.mediaOffset ?? 0) + part * scenePartSeconds, beats: points })
      setMoves([])
      if (!points.length) warn('未检测到明显重音，请换一段配乐')
    })
  }
  function suggest() {
    run('正在为切点匹配节拍…', async (progress) => {
      const result = await window.cutflow.intelligence('beats', { cuts: candidates })
      progress()
      const plan = beatMoves(result, candidates)
      setMoves(plan)
      if (!plan.length) warn('未找到合适的切点，可手动选择附近重音')
    })
  }
  function preview(at: number) {
    const player = audio.current!
    const fileTime = musicPosition(cue, at, asset.duration)
    player.currentTime = Math.max(0, fileTime - 0.75)
    stop.current = Math.min(asset.duration, fileTime + 0.8)
    void player.play().catch((e) => {
      if (e.name !== 'AbortError') warn('试听失败，请检查配乐')
    })
  }
  function change(id: number, beat: string) {
    const rest = moves.filter((m) => m.id !== id)
    if (beat) rest.push({ id, beat: +beat })
    setMoves(rest)
  }
  return (
    <>
      <p>
        先在本机提取节拍，再手动选择或交给模型匹配。模型只接收切点与节拍时间。应用时同步调整相邻片段的播放速度，保留原片内容和总时长。
      </p>
      <div className="creation-row">
        <button className="secondary" onClick={scan}>
          检测节拍
        </button>
        <label className="row-check">
          匹配范围
          <select
            value={radius}
            onChange={(e) => {
              limit(+e.target.value)
              setMoves([])
            }}
          >
            {[0.12, 0.2, 0.3, 0.5].map((s) => (
              <option key={s} value={s}>
                ± {s} 秒
              </option>
            ))}
          </select>
        </label>
        <button className="secondary" disabled={!candidates.length} onClick={suggest}>
          智能卡点
        </button>
        <audio
          controls
          preload="metadata"
          ref={audio}
          src={asset.url}
          onTimeUpdate={(e) => {
            if (stop.current && e.currentTarget.currentTime >= stop.current) {
              e.currentTarget.pause()
              stop.current = 0
            }
          }}
        />
      </div>
      {beats && (
        <>
          <div className="creation-row">
            <small>
              检测到 {beats.length} 个重音（绿色） · {candidates.length} 个可选切点（白色）
            </small>
            <button
              onClick={() => {
                publishBeats(asset)
                mark(undefined)
                setMoves([])
              }}
            >
              清除标记
            </button>
          </div>
          <svg
            className="beat-preview"
            aria-label="音乐节拍和切点"
            viewBox="0 0 1000 50"
            preserveAspectRatio="none"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              preview(start + ((e.clientX - r.left) * length) / r.width)
            }}
          >
            {beats.map((b, i) => (
              <path key={i} d={'M' + ((b - start) * 1000) / length + ' 20v28'} stroke="var(--accent)" />
            ))}
            {candidates.map((c) => (
              <path
                key={c.id}
                d={'M' + ((c.at - start) * 1000) / length + ' 0v17'}
                stroke="white"
                strokeWidth="2"
              />
            ))}
          </svg>
          <div className="creation-list">
            {candidates.length ? (
              candidates.map((c) => {
                const beat = moves.find((m) => m.id === c.id)?.beat
                return (
                  <div key={c.id} className="creation-row beat-choice">
                    <span>
                      切点 {c.id} · {stamp(c.at)}
                    </span>
                    <select
                      aria-label={'切点 ' + c.id + ' 的节拍'}
                      value={beat ?? ''}
                      onChange={(e) => change(c.id, e.target.value)}
                    >
                      <option value="">保留原切点</option>
                      {c.nearby.map((b) => (
                        <option key={b} value={b}>
                          {stamp(b)} · {b > c.at ? '推迟' : '提前'} {Math.round(Math.abs(b - c.at) * 1000)} ms
                        </option>
                      ))}
                    </select>
                    <button onClick={() => preview(beat ?? c.at)}>
                      <Play />
                      试听
                    </button>
                  </div>
                )
              })
            ) : (
              <p>此段没有可调整的切点，可先分割主轨或增加匹配范围。交叠转场处不参与卡点。</p>
            )}
          </div>
          <footer>
            <small>核对变速后的人声和字幕位置，必要时可整体撤销。</small>
            <button
              disabled={!moves.length}
              className="primary"
              onClick={() =>
                apply(() => quantize(project, cue.id, moves), '音乐卡点 · ' + moves.length + ' 处')
              }
            >
              应用 {moves.length} 处卡点
            </button>
          </footer>
        </>
      )}
    </>
  )
}
