import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  DiamondPlus,
  Eye,
  EyeOff,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  StepBack,
  StepForward,
  Trash2,
} from 'lucide-react'
import { editFps, frameTime, stepFrame } from '../core/editClock'
import { frameSize } from '../core/frameSize'
import { layerSize, layerValues, maxLayerKeys } from '../core/layers'
import { pictureRect, trackingAt, type TrackingDraft, type TrackingKey } from '../core/tracking'
import { trackingLayer } from '../core/trackingEdit'
import { TrackingGapError } from '../core/trackingFollow'
import type { Clip, Operation, Project } from '../core/types'
import { Icon, Modal, stamp, Transport } from './common'
import { GifPreview } from './GifPreview'
import { followTracking } from './trackingFollow'
import './trackingEditor.css'

type Props = {
  project: Project
  clip: Clip
  time: number
  initial: TrackingDraft
  sticker?: Operation
  llm: string | null
  save: (draft: TrackingDraft) => void
  close: () => void
}

type Point = { x: number; y: number }
const clamp = (n: number, min = 0, max = 100) => Math.min(max, Math.max(min, n))
const round = (n: number) => Math.round(n * 100) / 100

function Amount({
  name,
  value,
  change,
  min = 0,
  max = 100,
  unit = '%',
  slider = false,
}: {
  name: string
  value: number
  change: (n: number) => void
  min?: number
  max?: number
  unit?: string
  slider?: boolean
}) {
  const [input, type] = useState<string>()
  const title = unit ? name + '（' + unit + '）' : name
  return (
    <div className="tracking-amount">
      <span>{name}</span>
      {slider && (
        <input
          type="range"
          min={min}
          max={max}
          aria-label={'调节' + name}
          value={value}
          onChange={(e) => change(e.currentTarget.valueAsNumber)}
        />
      )}
      <input
        type="number"
        min={min}
        max={max}
        step="any"
        aria-label={title}
        value={input ?? round(value)}
        onBlur={() => type(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onChange={(e) => {
          const element = e.currentTarget
          if (!element.value) return type('')
          const n = clamp(element.valueAsNumber, min, max)
          if (!Number.isFinite(n)) return
          // Keep intermediate digits visible while typing a multi-digit value.
          type(element.valueAsNumber > max ? String(max) : element.value)
          change(n)
        }}
      />
      {unit && <small>{unit}</small>}
    </div>
  )
}

export function TrackingEditor({ project, clip, time, initial, sticker, llm, save, close }: Props) {
  const asset = useMemo(
    () => project.assets.find((a) => a.id === clip.assetId)!,
    [project.assets, clip.assetId],
  )
  const art = useMemo(
    () => sticker && project.assets.find((a) => a.id === sticker.assetId),
    [project.assets, sticker],
  )
  const frame = useMemo(() => frameSize(project, 1080), [project])
  const duration = clip.end - clip.start
  const timing = { duration, fps: project.fps }
  const [elapsed, move] = useState(() => clamp(time - clip.start, 0, duration))
  const [playing, setPlaying] = useState(false)
  const [visible, setVisible] = useState(true)
  const [draft, setDraft] = useState(initial)
  const [original, backup] = useState<TrackingKey[]>()
  const [subject, describe] = useState(sticker ? '人物' : '人脸')
  const [busy, setBusy] = useState(false)
  const [error, warn] = useState('')
  const [gaps, setGaps] = useState<TrackingGapError>()
  const [clock] = useState(() => new Transport())
  const task = useRef<AbortController | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const scrubber = useRef<HTMLInputElement>(null)
  const mask = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; dx: number; dy: number; resize?: Point; click: boolean } | undefined>(
    undefined,
  )
  const strengths = useRef({ mosaic: 28, blur: 16 })
  const { keys, kind, strength } = draft
  const maximum = sticker ? maxLayerKeys : 64
  const automatic = keys.filter((k) => k.auto).length
  const tolerance = 0.45 / editFps(project.fps)
  const current =
    keys.find((k) => k.time === elapsed) ?? keys.find((k) => Math.abs(k.time - elapsed) <= tolerance)
  const previous = keys.findLast((k) => k.time < (current?.time ?? elapsed))
  const next = keys.find((k) => k.time > (current?.time ?? elapsed))
  const picture = pictureRect(project, clip, elapsed)

  // Preview the exact transform keys that will be committed. The user can
  // still reduce an over-full draft before saving an animated sticker.
  const layer = useMemo(() => {
    if (!sticker || !keys.length) return sticker?.layer
    try {
      return trackingLayer(sticker, duration, keys)
    } catch {
      return undefined
    }
  }, [sticker, duration, keys])
  const pose = sticker?.layer && layerValues(layer ?? sticker.layer, (sticker.mediaOffset ?? 0) + elapsed)
  const point = pose && layer ? { x: pose.x, y: pose.y } : trackingAt(keys, elapsed)
  const size = art && pose && layerSize(art, frame, pose.scale)
  const width = size ? (100 * size.width) / frame.width : draft.width
  const height = size ? (100 * size.height) / frame.height : draft.height
  const x = sticker ? point.x : clamp(point.x, width / 2, 100 - width / 2)
  const y = sticker ? point.y : clamp(point.y, height / 2, 100 - height / 2)
  const left = x - width / 2,
    top = y - height / 2
  const blur = kind === 'blur'

  // Read only the region under the box from the same decoder. Use a small
  // backing surface for mosaic tiles, preserving the block size at 1080p.
  function draw() {
    const v = video.current,
      canvas = mask.current
    if (!v || !canvas || v.seeking || v.readyState < 2 || !v.videoWidth) return
    const pixels = blur ? 2 : strength
    const w = Math.max(1, Math.round((frame.width * width) / (100 * pixels)))
    const h = Math.max(1, Math.round((frame.height * height) / (100 * pixels)))
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    const c = canvas.getContext('2d', { alpha: false })
    if (!c) return
    c.clearRect(0, 0, w, h)
    c.imageSmoothingQuality = blur ? 'low' : 'high'
    c.drawImage(
      v,
      ((picture.x - left) * w) / width,
      ((picture.y - top) * h) / height,
      (picture.width * w) / width,
      (picture.height * h) / height,
    )
  }
  useLayoutEffect(() => {
    draw()
    clock.tick(Math.min(elapsed, duration - 1e-7))
  }, [elapsed, draft, visible])
  function stop() {
    video.current?.pause()
    setPlaying(false)
  }
  function seek(t: number) {
    stop()
    const at = clamp(t, 0, duration)
    move(at)
    const v = video.current!
    if (v.readyState) v.currentTime = clamp(clip.in + at * clip.speed, clip.in, clip.out - 0.0001)
  }
  useEffect(() => {
    if (!playing) return
    const v = video.current!
    let raf = 0
    function tick() {
      if (v.paused) return
      if (!v.seeking) {
        if (v.currentTime >= clip.out) return seek(duration)
        move(clamp((v.currentTime - clip.in) / clip.speed, 0, duration))
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, clip])
  async function play() {
    if (playing) return stop()
    const v = video.current!
    if (elapsed >= duration - 1e-6 || v.ended) seek(0)
    v.playbackRate = clip.speed
    try {
      await v.play()
    } catch (e) {
      if ((e as Error).name !== 'AbortError') warn('无法播放此片段，请检查素材连接。')
    }
  }
  function step(direction: number) {
    seek(stepFrame(timing, elapsed, direction))
  }
  function edit(patch: Partial<TrackingDraft>) {
    stop()
    warn('')
    setDraft((old) => ({ ...old, ...patch }))
  }
  function choose(kind: 'blur' | 'mosaic') {
    if (draft.kind === 'sticker' || draft.kind === kind) return
    strengths.current[draft.kind] = strength
    edit({ kind, strength: strengths.current[kind] })
  }
  function place(pos: Point) {
    if (busy) return
    if (!current && keys.length >= maximum) return warn('最多保留 ' + maximum + ' 个关键帧，请先删除一帧。')
    const key = { time: current?.time ?? elapsed, x: clamp(pos.x), y: clamp(pos.y) }
    edit({
      keys: keys
        .filter((k) => k !== current)
        .concat(key)
        .sort((a, b) => a.time - b.time),
    })
  }
  function pointer(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) * 100) / rect.width,
      y: ((e.clientY - rect.top) * 100) / rect.height,
    }
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    if (busy || e.button !== 0 || !e.isPrimary) return
    stop()
    e.currentTarget.setPointerCapture(e.pointerId)
    const cursor = pointer(e)
    const handle = (e.target as HTMLElement).dataset.handle
    const inside = (e.target as HTMLElement).closest('.tracking-box')
    const resize = handle ? { x, y } : undefined
    drag.current = {
      id: e.pointerId,
      dx: inside ? x - cursor.x : 0,
      dy: inside ? y - cursor.y : 0,
      resize,
      click: !!inside && !resize,
    }
    if (!inside) place({ x: round(cursor.x), y: round(cursor.y) })
  }
  function movePointer(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (busy || !d || d.id !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    d.click = false
    const cursor = pointer(e)
    if (d.resize)
      return edit({
        width: clamp(round(2 * Math.abs(cursor.x - d.resize.x)), 2),
        height: clamp(round(2 * Math.abs(cursor.y - d.resize.y)), 2),
      })
    place({ x: round(cursor.x + d.dx), y: round(cursor.y + d.dy) })
  }
  function cancel() {
    task.current?.abort()
    task.current = null
  }
  useLayoutEffect(() => cancel, [])
  async function follow() {
    if (busy || !subject.trim() || !llm) return
    stop()
    warn('')
    const job = new AbortController()
    task.current = job
    setBusy(true)
    try {
      const result = await followTracking(project, clip, keys, subject.trim(), job.signal)
      if (task.current !== job) return
      if (result.length > maximum) throw Error('建议超过 ' + maximum + ' 个关键帧。请减少手动点或缩短选区。')
      setGaps(undefined)
      backup(keys)
      edit({ keys: result })
      setVisible(true)
    } catch (e) {
      if (task.current !== job) return
      if (e instanceof TrackingGapError) setGaps(e)
      else warn((e as Error).message)
    } finally {
      if (task.current === job) {
        task.current = null
        setBusy(false)
      }
    }
  }
  function apply() {
    stop()
    try {
      save({ ...draft, keys: keys.length ? keys : [{ time: elapsed, ...point }] })
    } catch (e) {
      warn((e as Error).message)
    }
  }

  return (
    <Modal title={sticker ? '贴纸跟随' : '跟踪打码'} close={close}>
      <div className="tracking-editor">
        <div className="tracking-panes">
          <div className="tracking-view">
            <div className="tracking-heading">
              <b>主轨预览</b>
              {gaps ? (
                <>
                  <small className="tracking-warning" role="alert">
                    {gaps.outside ? '跟踪目标超出成片画面' : '部分画面未找到跟踪目标'}
                    ，未采用建议。点击橙色区间，用左右键逐帧复核。
                  </small>
                  <button onClick={() => setGaps(undefined)}>清除标记</button>
                </>
              ) : (
                <small>点击定位，拖动修正关键帧</small>
              )}
              <span className="spacer" />
              <Icon
                title={visible ? '隐藏效果' : '显示效果'}
                aria-pressed={visible}
                onClick={() => setVisible(!visible)}
              >
                {visible ? <Eye /> : <EyeOff />}
              </Icon>
            </div>
            <div className="tracking-well">
              <div
                className="tracking-stage"
                aria-label="跟踪画布"
                aria-disabled={busy}
                style={{
                  aspectRatio: frame.width / frame.height,
                  width: 'min(100%, calc(var(--tracking-height) * ' + frame.width / frame.height + '))',
                }}
                onPointerDown={down}
                onPointerMove={movePointer}
                onPointerUp={(e) => {
                  if (drag.current?.id === e.pointerId && drag.current.click) {
                    const point = pointer(e)
                    place({ x: round(point.x), y: round(point.y) })
                  }
                }}
                onLostPointerCapture={() => {
                  drag.current = undefined
                }}
              >
                <video
                  ref={video}
                  muted
                  playsInline
                  src={asset.url}
                  preload="auto"
                  style={{
                    left: picture.x + '%',
                    top: picture.y + '%',
                    width: picture.width + '%',
                    height: picture.height + '%',
                  }}
                  onLoadedMetadata={() => seek(elapsed)}
                  onLoadedData={draw}
                  onSeeked={draw}
                  onPlaying={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onEnded={() => seek(duration)}
                  onError={() => warn('无法读取主轨画面，请检查素材连接。')}
                />
                <div
                  className="tracking-box"
                  style={{
                    left: left + '%',
                    top: top + '%',
                    width: width + '%',
                    height: height + '%',
                    transform: 'rotate(' + (pose?.rotation ?? 0) + 'deg)',
                  }}
                >
                  {sticker && art && pose ? (
                    <div className="tracking-sticker" style={{ opacity: visible ? pose.opacity / 100 : 0 }}>
                      {art.gif ? (
                        <GifPreview
                          shot={{
                            id: sticker.id,
                            asset: art,
                            assetId: art.id,
                            layer: sticker.layer,
                            start: 0,
                            end: duration,
                            mediaOffset: sticker.mediaOffset,
                          }}
                          clock={clock}
                          fail={() => warn('无法读取 GIF 贴纸，请检查素材连接。')}
                        />
                      ) : (
                        <img
                          src={art.imageUrl}
                          alt=""
                          draggable={false}
                          onError={() => warn('无法读取贴纸，请检查素材连接。')}
                        />
                      )}
                    </div>
                  ) : (
                    <div className="tracking-mask" hidden={!visible}>
                      <canvas
                        ref={mask}
                        style={{
                          imageRendering: blur ? 'auto' : 'pixelated',
                          filter: blur ? 'blur(' + (100 * strength) / frame.width + 'cqw)' : 'none',
                        }}
                      />
                    </div>
                  )}
                  {!sticker &&
                    !playing &&
                    ['nw', 'sw', 'ne', 'se'].map((side) => (
                      <span key={side} data-handle={side} title="拖动调整遮挡大小" />
                    ))}
                </div>
              </div>
            </div>
            <div className="tracking-transport">
              <Icon title="上一帧" disabled={!elapsed} onClick={() => step(-1)}>
                <StepBack />
              </Icon>
              <Icon title={playing ? '暂停片段' : '播放片段'} onClick={() => void play()}>
                {playing ? <Pause /> : <Play />}
              </Icon>
              <Icon title="下一帧" disabled={elapsed >= duration} onClick={() => step(1)}>
                <StepForward />
              </Icon>
              <time>{stamp(elapsed)}</time>
              <div className="tracking-strip">
                {gaps && (
                  <div className="tracking-gaps">
                    {gaps.ranges.map(({ start, end, at }, i) => (
                      <button
                        key={at}
                        title={'复核区间 ' + (i + 1) + ' · ' + stamp(start) + ' – ' + stamp(end)}
                        style={{
                          left: (100 * start) / duration + '%',
                          width: (100 * (end - start)) / duration + '%',
                        }}
                        onClick={() => {
                          seek(at)
                          scrubber.current?.focus()
                        }}
                      />
                    ))}
                  </div>
                )}
                <input
                  ref={scrubber}
                  type="range"
                  min={0}
                  max={duration}
                  step="any"
                  value={elapsed}
                  aria-label="片段时间"
                  aria-valuetext={stamp(elapsed)}
                  title="左右键逐帧调整，空格键播放或暂停"
                  onChange={(e) => seek(frameTime(timing, e.currentTarget.valueAsNumber))}
                  onKeyDown={(e) => {
                    if (e.code === 'Space') {
                      e.preventDefault()
                      if (!e.repeat) void play()
                    }
                    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                      e.preventDefault()
                      step(e.key === 'ArrowLeft' ? -1 : 1)
                    }
                  }}
                />
                <div>
                  {keys.map((k) => (
                    <button
                      key={k.time}
                      title={(k.auto ? '自动' : '手动') + '关键帧 · ' + stamp(k.time)}
                      data-auto={!!k.auto}
                      aria-pressed={current === k}
                      style={{ left: (100 * k.time) / duration + '%' }}
                      onClick={() => seek(k.time)}
                    />
                  ))}
                </div>
              </div>
              <time>{stamp(duration)}</time>
            </div>
            <div className="tracking-keys">
              <small>
                {keys.length +
                  ' / ' +
                  maximum +
                  ' 个关键帧' +
                  (current ? (current.auto ? ' · 自动' : ' · 手动') : '')}
              </small>
              <div className="spacer" />
              <Icon title="上一关键帧" disabled={!previous} onClick={() => seek(previous!.time)}>
                <ChevronLeft />
              </Icon>
              <button
                className="secondary"
                disabled={busy || (!!current && !current.auto)}
                onClick={() => place(point)}
              >
                <DiamondPlus />
                {current?.auto ? '改为手动' : '添加关键帧'}
              </button>
              <Icon title="下一关键帧" disabled={!next} onClick={() => seek(next!.time)}>
                <ChevronRight />
              </Icon>
              <Icon
                title="删除关键帧"
                disabled={!current || busy}
                onClick={() => edit({ keys: keys.filter((k) => k !== current) })}
              >
                <Trash2 />
              </Icon>
              <button
                disabled={busy || !keys.length}
                onClick={() => {
                  edit({ keys: [] })
                  backup(undefined)
                }}
              >
                <RotateCcw />
                重置轨迹
              </button>
            </div>
          </div>
          <div className="tracking-panel">
            <fieldset disabled={busy}>
              {sticker ? (
                <div className="tracking-art">
                  <b>{art?.name}</b>
                  <small>位置跟随轨迹，缩放、旋转与透明度保留原动画。</small>
                </div>
              ) : (
                <>
                  <div className="tracking-kinds">
                    <button aria-pressed={!blur} onClick={() => choose('mosaic')}>
                      马赛克
                    </button>
                    <button aria-pressed={blur} onClick={() => choose('blur')}>
                      局部模糊
                    </button>
                  </div>
                  <Amount name="区域宽度" slider min={2} value={width} change={(width) => edit({ width })} />
                  <Amount
                    name="区域高度"
                    slider
                    min={2}
                    value={height}
                    change={(height) => edit({ height })}
                  />
                  <Amount
                    name={blur ? '模糊强度' : '像素块大小'}
                    slider
                    min={blur ? 1 : 4}
                    max={blur ? 60 : 96}
                    value={strength}
                    unit=""
                    change={(strength) => edit({ strength })}
                  />
                </>
              )}
              <div className="tracking-center">
                <Amount name="水平" value={point.x} change={(x) => place({ ...point, x })} />
                <Amount name="垂直" value={point.y} change={(y) => place({ ...point, y })} />
              </div>
            </fieldset>
            <div className="tracking-follow">
              <label>
                跟踪主体
                <input
                  type="text"
                  aria-label="跟踪主体"
                  value={subject}
                  disabled={busy || !llm}
                  placeholder="人脸、车牌或商品"
                  maxLength={100}
                  onChange={(e) => describe(e.currentTarget.value)}
                />
              </label>
              <small role="status">
                {busy
                  ? '正在分析主体位置，手动关键帧会保留。'
                  : llm
                    ? '确认后发送主体描述和最多 8 张未打码的原画缩略图。保留手动关键帧。'
                    : '请在设置中心启用支持图片的剪辑模型。'}
              </small>
              <div className="tracking-actions">
                {busy ? (
                  <button
                    className="secondary"
                    onClick={() => {
                      cancel()
                      setBusy(false)
                    }}
                  >
                    取消分析
                  </button>
                ) : (
                  <button
                    className="secondary"
                    disabled={!llm || !subject.trim()}
                    onClick={() => void follow()}
                  >
                    <Sparkles />
                    智能跟踪
                  </button>
                )}
                {original && !busy && (
                  <button
                    title="恢复分析前的轨迹，分析后的手动点也会撤销"
                    onClick={() => {
                      edit({ keys: original })
                      backup(undefined)
                    }}
                  >
                    撤销建议
                  </button>
                )}
              </div>
            </div>
            <div className="tracking-legend">
              <small data-auto="false">手动 {keys.length - automatic}</small>
              <small data-auto="true">自动 {automatic}</small>
              <span className="spacer" />
              <small>
                {stamp(clip.start)} – {stamp(clip.end)}
              </small>
            </div>
          </div>
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <footer>
          <small role="note">
            {sticker
              ? '自动建议可能偏离主体，请在合成预览中复核贴纸位置。'
              : '自动跟踪无法保证全程遮挡，请在合成预览中逐帧复核。'}
          </small>
          <div className="spacer" />
          <button onClick={close}>取消</button>
          <button className="primary" disabled={busy} onClick={apply}>
            应用跟踪
          </button>
        </footer>
      </div>
    </Modal>
  )
}
