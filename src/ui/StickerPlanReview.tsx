import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { Pause, Play, StepBack, StepForward } from 'lucide-react'
import { editFps, stepFrame } from '../core/editClock'
import { frameSize } from '../core/frameSize'
import { layerSize, layerValues } from '../core/layers'
import { stickerIntro, stickerIntros } from '../core/stickers'
import { compile, outputSpan } from '../core/timeline'
import type { Asset, Operation, Project, Timeline, VideoLayer } from '../core/types'
import { Icon, Modal, stamp, Transport } from './common'
import { GifPreview } from './GifPreview'
import './stickerPlanReview.css'

type Props = {
  project: Project
  next: Project
  steps: Operation[]
  accept: () => void
  close: () => void
}

const round = (n: number) => Math.round(n * 100) / 100
const percent = (n: number) => round(n) + '%'
const name = (a: Asset) => a.name.replace(/\.(?:png|gif|jpe?g|webp)$/i, '')

// Presets are stored as ordinary editable keys. Use their actual values,
// never the wording of a prompt, when naming an animation in the review.
function animation(layer: VideoLayer, offset: number, duration: number, rate: number) {
  const keys = layer.keys
  if (!keys) return '无'
  if (Math.floor(duration * rate + 1e-7) >= 4) {
    for (const style of stickerIntros) {
      const expected = stickerIntro(layer, offset, duration, rate, style).keys!
      if (
        expected.length === keys.length &&
        expected.every(
          (key, i) =>
            key.easing === keys[i].easing &&
            Math.abs(key.time - keys[i].time) < 1e-7 &&
            (['x', 'y', 'scale', 'opacity', 'rotation'] as const).every(
              (k) => Math.abs((key[k] ?? layer[k]) - (keys[i][k] ?? layer[k])) < 1e-7,
            ),
        )
      )
        return style
    }
  }
  return keys.some((k) => k.auto) ? '跟随' : '自定义'
}

function details(op: Operation, timeline: Timeline, asset: Asset) {
  const layer = op.layer!
  const offset = op.mediaOffset ?? 0
  const { start, end, duration } = outputSpan(timeline, op.start, op.end)
  const times = (layer.keys ?? []).map((k) => k.time - offset).filter((t) => t >= 0 && t <= duration)
  const values = {
    贴纸: name(asset),
    格式: asset.gif ? 'GIF 循环' : (asset.name.split('.').pop()?.toUpperCase() ?? '图片'),
    开始: stamp(start),
    结束: stamp(end),
    轨道: '叠加 ' + layer.track,
    基础位置: percent(layer.x) + '，' + percent(layer.y),
    缩放: percent(layer.scale),
    旋转: round(layer.rotation) + '°',
    不透明度: percent(layer.opacity),
    变换动画: animation(layer, offset, duration, editFps(timeline.fps)),
    关键帧: times.length + ' 个',
  }
  return {
    shot: { id: op.id, assetId: asset.id, asset, start: 0, end: duration, mediaOffset: offset, layer },
    times,
    values,
  }
}

type Details = ReturnType<typeof details>

function Preview({ project, item }: { project: Project; item: Details }) {
  const { shot, times } = item
  const { layer, asset, mediaOffset, end: duration } = shot
  const [clock] = useState(() => new Transport())
  const [failed, fail] = useState(false)
  const [playing, play] = useState(false)
  // Show the settled sticker on first open when its entrance starts invisible.
  // Playing from this end position always restarts at the beginning.
  const [elapsed, move] = useState(() =>
    layerValues(layer, mediaOffset).opacity === 0 && layerValues(layer, mediaOffset + duration).opacity > 0
      ? duration
      : 0,
  )
  const frame = useMemo(() => frameSize(project, 1080), [project])
  const ratio = frame.width / frame.height
  const pose = layerValues(layer, elapsed + mediaOffset)
  const size = layerSize(asset, frame, pose.scale)
  const previous = times.findLast((t) => t < elapsed - 1e-7)
  const next = times.find((t) => t > elapsed + 1e-7)
  const seek = (t: number) => {
    play(false)
    move(t)
  }
  useLayoutEffect(() => clock.tick(Math.min(elapsed, duration - 1e-7)), [elapsed, duration, clock])
  useEffect(() => {
    if (!playing) return
    const origin = performance.now() - clock.time * 1000
    let handle: number
    const tick = () => {
      const t = Math.min(duration, (performance.now() - origin) / 1000)
      move(t)
      if (t >= duration) play(false)
      else handle = requestAnimationFrame(tick)
    }
    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [playing, duration, clock])
  function toggle() {
    if (elapsed >= duration) move(0)
    play(!playing)
  }
  return (
    <div className="sticker-plan-preview">
      <div className="sticker-plan-well">
        <div
          className="sticker-plan-stage"
          style={{ aspectRatio: ratio, width: 'min(100cqw, ' + 100 * ratio + 'cqh)' }}
        >
          {!failed && (
            <div
              className="sticker-plan-art"
              style={{
                left: pose.x + '%',
                top: pose.y + '%',
                width: (size.width / frame.width) * 100 + '%',
                height: (size.height / frame.height) * 100 + '%',
                transform: 'translate(-50%, -50%) rotate(' + pose.rotation + 'deg)',
                opacity: pose.opacity / 100,
              }}
            >
              {asset.gif ? (
                <GifPreview shot={shot} clock={clock} fail={() => fail(true)} />
              ) : (
                <img
                  src={asset.imageUrl ?? asset.poster}
                  alt={name(asset)}
                  draggable={false}
                  onError={() => fail(true)}
                />
              )}
            </div>
          )}
        </div>
        {failed ? (
          <small role="alert">贴纸预览加载失败，请检查素材。</small>
        ) : (
          pose.opacity === 0 && <small>当前帧完全透明</small>
        )}
      </div>
      <div className="sticker-plan-transport">
        <Icon title={playing ? '暂停贴纸' : '播放贴纸'} onClick={toggle}>
          {playing ? <Pause /> : <Play />}
        </Icon>
        <time>{stamp(elapsed)}</time>
        <div className="sticker-plan-scrubber">
          <input
            type="range"
            min="0"
            max={duration}
            step="any"
            value={elapsed}
            aria-label="贴纸预览时间"
            aria-valuetext={stamp(elapsed)}
            onChange={(e) => seek(e.currentTarget.valueAsNumber)}
            onKeyDown={(e) => {
              if (e.code === 'Space') {
                e.preventDefault()
                if (!e.repeat) toggle()
              }
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault()
                seek(stepFrame({ duration, fps: project.fps }, elapsed, e.key === 'ArrowLeft' ? -1 : 1))
              }
            }}
          />
          <div>
            {times.map((t) => (
              <button
                key={t}
                style={{ left: (t / duration) * 100 + '%' }}
                title={'定位到关键帧 ' + stamp(t)}
                aria-pressed={Math.abs(t - elapsed) < 1e-7}
                onClick={() => seek(t)}
              />
            ))}
          </div>
        </div>
        <time>{stamp(duration)}</time>
        {!!times.length && (
          <>
            <Icon title="上一个关键帧" disabled={previous === undefined} onClick={() => seek(previous!)}>
              <StepBack />
            </Icon>
            <Icon title="下一个关键帧" disabled={next === undefined} onClick={() => seek(next!)}>
              <StepForward />
            </Icon>
          </>
        )}
      </div>
      <small className="sticker-plan-pose">
        X {percent(pose.x)}　Y {percent(pose.y)}　缩放 {percent(pose.scale)}　旋转 {round(pose.rotation)}
        °　不透明度 {percent(pose.opacity)}
      </small>
    </div>
  )
}

export default function StickerPlanReview({ project, next, steps, accept, close }: Props) {
  const [index, select] = useState(0)
  const [original, compare] = useState(false)
  const timeline = useMemo(() => compile(next), [next])
  const assets = useMemo(() => new Map(next.assets.map((a) => [a.id, a])), [next.assets])
  const step = steps[index]
  const prev = project.operations.find((o) => o.id === step.id)
  const before = prev && details(prev, timeline, assets.get(prev.assetId!)!)
  const after = details(step, timeline, assets.get(step.assetId!)!)
  const current = before && original ? before : after
  return (
    <Modal title="审阅贴纸" close={close}>
      <div className="sticker-plan-review">
        <div className="sticker-plan-heading">
          <b>{prev ? (prev.assetId === step.assetId ? '调整' : '替换') : '新增'}</b>
          {steps.length > 1 ? (
            <select
              aria-label="选择贴纸指令"
              value={index + 1}
              onChange={(e) => {
                select(Number(e.currentTarget.value) - 1)
                compare(false)
              }}
            >
              {steps.map((op, i) => (
                <option key={op.id} value={i + 1}>
                  {i + 1} · {name(assets.get(op.assetId!)!)}
                </option>
              ))}
            </select>
          ) : (
            <h2 title={after.values.贴纸}>{after.values.贴纸}</h2>
          )}
          <span className="spacer" />
          <small>位置示意 · {next.ratio === 'original' ? '原始画幅' : next.ratio}</small>
        </div>
        <div className="sticker-plan-panes">
          <Preview key={index + '-' + original} project={next} item={current} />
          <div className="sticker-plan-details" data-compare={!!before}>
            {before && (
              <>
                <small>预览</small>
                <button aria-pressed={original} onClick={() => compare(true)}>
                  修改前
                </button>
                <button aria-pressed={!original} onClick={() => compare(false)}>
                  修改后
                </button>
              </>
            )}
            {(Object.keys(after.values) as (keyof Details['values'])[]).map((k) => (
              <div className="sticker-plan-field" key={k}>
                <small>{k}</small>
                {before && <span title={before.values[k]}>{before.values[k]}</span>}
                <span data-change={!!before && before.values[k] !== after.values[k]} title={after.values[k]}>
                  {after.values[k]}
                </span>
              </div>
            ))}
          </div>
        </div>
        <footer>
          <small>共 {steps.length} 项，应用后可整批撤销。</small>
          <span className="spacer" />
          <button onClick={close}>取消</button>
          <button className="primary" onClick={accept}>
            应用贴纸
          </button>
        </footer>
      </div>
    </Modal>
  )
}
