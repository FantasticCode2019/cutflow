import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader, Play, Pause, ScanSearch, X } from 'lucide-react'
import {
  findScenes,
  scenePartSeconds,
  sceneSize,
  type SceneAnalysis,
  type SceneFrame,
  type SceneMatch,
  type Scene,
} from '../core/scenes'
import type { Asset, Timeline } from '../core/types'
import { visualTags } from '../core/visual'
import { Modal, stamp } from './common'

export type AppendScene = (asset: Asset, scene: Scene) => Timeline | boolean | undefined
type Props = {
  videos: Asset[]
  currentId?: string
  close: () => void
  append?: AppendScene
  analyses: SceneAnalysis[]
  remember: (results: SceneAnalysis[]) => void
}

function Thumbnail({ frame, asset }: { frame: SceneFrame; asset: Asset }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = ref.current!.getContext('2d')!
    const image = ctx.createImageData(sceneSize.width, sceneSize.height)
    const { pixels } = frame
    for (let i = 0; i < pixels.length; i += 4) {
      image.data[i] = pixels[i + 2]
      image.data[i + 1] = pixels[i + 1]
      image.data[i + 2] = pixels[i]
      image.data[i + 3] = 255
    }
    ctx.putImageData(image, 0, 0)
  }, [frame])
  return <canvas {...sceneSize} ref={ref} style={{ aspectRatio: asset.width + '/' + asset.height }} />
}

function ScenePreview({
  match,
  append,
  disabled,
  close,
}: {
  match: SceneMatch
  append?: AppendScene
  disabled: boolean
  close: () => void
}) {
  const { asset, scene, frame } = match
  const video = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const element = video.current!
    element.pause()
    setPlaying(false)
    element.currentTime = frame.time
    setFailed(false)
  }, [frame])
  useEffect(() => {
    if (!playing) return
    const player = video.current!
    let tick = 0
    function checkEnd() {
      if (player.currentTime >= scene.end || player.ended) {
        player.pause()
        player.currentTime = frame.time
      } else if (!player.paused) tick = requestAnimationFrame(checkEnd)
    }
    tick = requestAnimationFrame(checkEnd)
    return () => cancelAnimationFrame(tick)
  }, [playing, scene, frame])
  function play() {
    const element = video.current!
    if (!element.paused) return element.pause()
    if (
      element.currentTime <= scene.start ||
      element.currentTime >= scene.end ||
      element.currentTime === frame.time
    )
      element.currentTime = scene.start
    void element.play().catch((e) => {
      if (e.name !== 'AbortError') setFailed(true)
    })
  }
  function add() {
    if (append?.(asset, scene)) close()
  }
  return (
    <div className="scene-preview">
      <video
        key={asset.id}
        ref={video}
        src={asset.url}
        muted
        playsInline
        aria-label="场景预览"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={() => setFailed(true)}
      />
      <div className="scene-preview-name" title={asset.name}>
        {asset.name}
      </div>
      <div className="scene-times">
        {stamp(scene.start)} – {stamp(scene.end)}
      </div>
      <small>
        匹配于 {stamp(frame.time)} · {frame.visual.tags.join(' · ') || '无明显色彩标签'}
      </small>
      {failed && <div className="error">预览失败，请检查素材</div>}
      <div className="scene-actions">
        <button className="secondary" onClick={play}>
          {playing ? <Pause /> : <Play />}
          {playing ? '暂停' : '播放场景'}
        </button>
        {append ? (
          <button className="primary" disabled={disabled} onClick={add}>
            追加此场景
          </button>
        ) : (
          <small>请切换至成片后追加</small>
        )}
      </div>
    </div>
  )
}

const pageSize = 40
export function SceneBrowser({ videos, currentId, close, append, analyses, remember }: Props) {
  const [choice, choose] = useState(currentId)
  const asset = videos.find((a) => a.id === choice) ?? videos[0]
  const [part, setPart] = useState(0)
  const [query, search] = useState('')
  const [tag, setTag] = useState('')
  const [reference, similar] = useState<SceneMatch>()
  const [selected, select] = useState<Scene>()
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const [page, setPage] = useState(0)
  const active = useRef(false)
  const results = useMemo(
    () => findScenes(videos, analyses, query, tag, reference),
    [videos, analyses, query, tag, reference],
  )
  const shown = results.slice(page * pageSize, (page + 1) * pageSize)
  const current = shown.find((item) => item.scene === selected) ?? shown[0]
  const parts = Math.ceil(asset.duration / scenePartSeconds)
  const cached = analyses.find((a) => a.assetId === asset.id && a.start === part * scenePartSeconds)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.scrollTo(0, 0)
  }, [query, tag, reference, page, analyses])
  function reset() {
    setPage(0)
    select(undefined)
  }
  function stop() {
    if (active.current) {
      active.current = false
      window.cutflow.cancel('scenes')
    }
  }
  useEffect(() => stop, [])
  function cancel() {
    stop()
    close()
  }
  async function scan() {
    report('')
    wait(true)
    active.current = true
    try {
      const next = await window.cutflow.analyzeScenes(asset.id, part)
      if (!active.current) return
      remember([next, ...analyses.filter((a) => a !== cached)].slice(0, 4))
      search('')
      setTag('')
      similar(undefined)
      reset()
    } catch (e) {
      if (active.current)
        report((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      active.current = false
      wait(false)
    }
  }
  return (
    <Modal title="场景检索" close={cancel}>
      <div className="scene-browser">
        <div className="scene-toolbar">
          <select
            aria-label="分析视频"
            disabled={busy}
            value={asset.id}
            onChange={(e) => {
              choose(e.target.value)
              setPart(0)
              report('')
            }}
          >
            {videos.map((a) => (
              <option value={a.id} key={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          {parts > 1 && (
            <select
              className="scene-part"
              aria-label="分析范围"
              disabled={busy}
              value={part}
              onChange={(e) => setPart(+e.target.value)}
            >
              {Array.from({ length: parts }, (_, i) => (
                <option key={i} value={i}>
                  {stamp(i * scenePartSeconds, false)} –{' '}
                  {stamp(Math.min(asset.duration, (i + 1) * scenePartSeconds), false)}
                </option>
              ))}
            </select>
          )}
          {busy ? (
            <button className="secondary" onClick={stop}>
              <Loader className="spin" />
              取消分析
            </button>
          ) : (
            <button className="secondary" onClick={scan}>
              <ScanSearch />
              {cached ? '重新分析' : '分析场景'}
            </button>
          )}
        </div>
        <small>本机每秒采样 4 帧，估算明显切镜位置。短镜头和渐变可能漏检。仅保留最近 4 次分析。</small>
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        {analyses.length > 0 && (
          <>
            <div className="scene-toolbar">
              <input
                placeholder="搜已分析的视频名称、冷色、明亮…"
                aria-label="搜索场景"
                value={query}
                onChange={(e) => {
                  search(e.target.value)
                  reset()
                }}
              />
              <select
                className="scene-filter"
                aria-label="筛选场景颜色"
                value={tag}
                onChange={(e) => {
                  setTag(e.target.value)
                  reset()
                }}
              >
                <option value="">全部画面</option>
                {visualTags.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              {reference ? (
                <button
                  className="secondary"
                  title={reference.asset.name + ' · ' + stamp(reference.frame.time)}
                  onClick={() => {
                    similar(undefined)
                    reset()
                  }}
                >
                  <X />
                  取消相似
                </button>
              ) : (
                <button
                  className="secondary"
                  disabled={!current}
                  onClick={() => {
                    similar(current)
                    search('')
                    setTag('')
                    reset()
                  }}
                >
                  <ScanSearch />
                  相似场景
                </button>
              )}
            </div>
            <div className="scene-results">
              <div className="scene-left">
                <div ref={list} className="scene-list">
                  {shown.map(({ asset, scene, frame }) => (
                    <button
                      key={asset.id + '-' + scene.start}
                      className="scene-card"
                      aria-pressed={current?.scene === scene}
                      onClick={() => select(scene)}
                    >
                      <Thumbnail asset={asset} frame={frame} />
                      <span>
                        <b title={asset.name}>{asset.name}</b>
                        <span className="scene-times">
                          {stamp(scene.start)} – {stamp(scene.end)}
                        </span>
                      </span>
                    </button>
                  ))}
                  {!current && <small>没有匹配的场景</small>}
                </div>
                <div className="scene-pagination">
                  <small>{results.length} 个场景</small>
                  {results.length > pageSize && (
                    <>
                      <button disabled={page === 0} onClick={() => setPage(page - 1)}>
                        上一页
                      </button>
                      <small>
                        {page + 1}/{Math.ceil(results.length / pageSize)}
                      </small>
                      <button
                        disabled={(page + 1) * pageSize >= results.length}
                        onClick={() => setPage(page + 1)}
                      >
                        下一页
                      </button>
                    </>
                  )}
                </div>
              </div>
              {current && <ScenePreview match={current} append={append} disabled={busy} close={cancel} />}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
