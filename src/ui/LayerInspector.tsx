import { useLayoutEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Diamond,
  Eye,
  EyeOff,
  Layers,
  RotateCcw,
  Scissors,
  ScanFace,
  Sticker,
  Trash2,
  X,
} from 'lucide-react'
import { layerSpan, placeLayer, type LayerOp } from '../core/layerEditing'
import {
  keyAt,
  layerPose,
  layerTracks,
  layerValues,
  maxLayerKeys,
  removeLayerKey,
  setLayerEasing,
  setLayerKey,
} from '../core/layers'
import { stickerIntros, stickerIntro } from '../core/stickers'
import { editFps } from '../core/editClock'
import type { Asset, LayerEasing, Timeline, VideoLayer } from '../core/types'
import { listenLayerDraft, previewLayer } from './LayerCanvas'
import { Icon, stamp, type Transport } from './common'
import './layerInspector.css'

interface Props {
  asset: Asset
  op: LayerOp
  timeline: Timeline
  clock: Transport
  change: (op: LayerOp, seek?: number) => void
  close: () => void
  remove: () => void
  split: () => void
  follow: () => void
  error: (e: unknown) => void
}

type Property = keyof ReturnType<typeof layerValues>
const limits: Record<Property, [number, number]> = {
  x: [0, 100],
  y: [0, 100],
  scale: [5, 200],
  rotation: [-180, 180],
  opacity: [0, 100],
}
const curves: [LayerEasing, string, string, string][] = [
  ['linear', '线性', '匀速变化', 'M2 14L26 2'],
  ['ease-in', '缓入', '先慢后快', 'M2 14Q14 14 26 2'],
  ['ease-out', '缓出', '先快后慢', 'M2 14Q14 2 26 2'],
  ['ease-in-out', '缓入缓出', '先慢后快，再减速', 'M2 14Q8 14 14 8T26 2'],
  ['hold', '保持', '到下一点才切换', 'M2 14H26V2'],
]

// Local text while typing, then a single history entry on Enter or focus loss.
function Field({
  name,
  value,
  unit = '%',
  set,
  pause,
  range,
  preview,
  disabled,
}: {
  name: string
  value: number
  unit?: string
  set: (value: number) => void
  pause: () => void
  range?: [number, number]
  preview?: (n?: number) => void
  disabled?: boolean
}) {
  const [draft, edit] = useState<string>()
  const shown = String(+value.toFixed(3))
  const initial = useRef(shown)
  return (
    <label className="layer-value">
      <span>{name}</span>
      <input
        type="number"
        aria-label={name}
        disabled={disabled}
        value={draft ?? shown}
        min={range?.[0]}
        max={range?.[1]}
        title={range && range[0] + ' 至 ' + range[1] + unit}
        step="any"
        onFocus={() => {
          pause()
          initial.current = shown
        }}
        onChange={(e) => {
          edit(e.target.value)
          preview?.(e.target.validity.valid && e.target.value ? e.target.valueAsNumber : undefined)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            preview?.()
            edit(undefined)
          }
        }}
        onBlur={() => {
          preview?.()
          edit(undefined)
          if (draft && Number(draft) !== Number(initial.current) && Number.isFinite(Number(draft)))
            set(Number(draft))
        }}
      />
      <small>{unit}</small>
    </label>
  )
}

export function LayerInspector({
  asset,
  op,
  timeline: t,
  clock,
  change,
  close,
  remove,
  split,
  follow,
  error,
}: Props) {
  const [now, display] = useState(clock.time)
  const [draft, renderDraft] = useState<VideoLayer>()
  const slider = useRef<
    { pointer: number; initial: number; value?: number; cancelled?: boolean } | undefined
  >(undefined)
  const { layer } = op
  const hidden = op.status === 'disabled'
  const { start, end, offset, length } = layerSpan(t, op, asset)
  useLayoutEffect(() => {
    renderDraft(undefined)
    slider.current = undefined
    const unsubscribe = listenLayerDraft(clock, op.id, renderDraft)
    const stop = clock.subscribe((at) => display(at < start - 1e-8 ? -1 : Math.min(at, end)))
    return () => {
      unsubscribe()
      stop()
      previewLayer(clock, op.id)
    }
  }, [op, clock, start, end])
  const inside = now >= start - 1e-8 && now < end
  const time = offset + Math.max(0, Math.min(length, now - start))
  const pose = layerValues(draft ?? layer, time)
  const keys = (layer.keys ?? []).filter((k) => k.time >= offset - 1e-8 && k.time < offset + length - 1e-8)
  const rate = editFps(t.fps)
  const current = inside ? keyAt(layer, time, rate) : undefined
  const animated = !!layer.keys?.length
  const locked = animated && (!inside || hidden)
  const cursor = current?.time ?? (inside ? time : now < start ? -Infinity : Infinity)
  const previous = keys.findLast((k) => k.time < cursor)
  const next = keys.find((k) => k.time > cursor)
  const seek = (seconds: number) => {
    clock.pause()
    clock.seek(seconds)
  }
  const update = (build: () => VideoLayer) => {
    clock.pause()
    try {
      change({ ...op, layer: build() })
    } catch (e) {
      error(e)
    }
  }
  function preview(prop: Property, n?: number) {
    try {
      previewLayer(clock, op.id, n === undefined ? undefined : layerPose(layer, time, { [prop]: n }, rate))
    } catch {
      // No partial pose when the key limit is reached. Commit reports the
      // validation error once, not on every drag or keystroke.
      previewLayer(clock, op.id)
    }
  }
  function finishSlider(commit: boolean) {
    const gesture = slider.current
    if (!gesture) return
    slider.current = undefined
    previewLayer(clock, op.id)
    const opacity = gesture.value
    if (commit && !gesture.cancelled && opacity !== undefined && opacity !== gesture.initial)
      update(() => layerPose(layer, time, { opacity }, rate))
  }
  function field(name: string, prop: Property) {
    return (
      <Field
        name={name}
        value={pose[prop]}
        range={limits[prop]}
        disabled={locked}
        pause={clock.pause}
        unit={prop === 'rotation' ? '°' : '%'}
        preview={(n) => preview(prop, n)}
        set={(n) => update(() => layerPose(layer, time, { [prop]: n }, rate))}
      />
    )
  }
  function timing(name: string, prop: 'start' | 'length' | 'offset') {
    const values = { start, length, offset }
    return (
      <Field
        name={name}
        value={values[prop]}
        unit="秒"
        pause={clock.pause}
        set={(n) => {
          try {
            const v = { ...values, [prop]: n }
            change(placeLayer(t, op, asset, v.start, v.length, v.offset), v.start)
          } catch (e) {
            error(e)
          }
        }}
      />
    )
  }
  return (
    <section
      className="layer-inspector pane"
      aria-label="叠加画面属性"
      onKeyDown={(e) => {
        if (e.code === 'Space' && e.target instanceof HTMLButtonElement) e.stopPropagation()
      }}
    >
      <header>
        <h2>
          {layer.sticker ? (
            <>
              <Sticker />
              贴纸
            </>
          ) : (
            <>
              <Layers />
              叠加画面
            </>
          )}
        </h2>
        {layer.sticker && (
          <button
            type="button"
            className="follow-sticker"
            disabled={hidden}
            onClick={follow}
            title="让贴纸跟随人物或物体"
          >
            <ScanFace />
            贴纸跟随
          </button>
        )}
        <Icon
          title={hidden ? '显示叠加画面' : '隐藏叠加画面'}
          onClick={() => change({ ...op, status: hidden ? 'applied' : 'disabled' })}
        >
          {hidden ? <EyeOff /> : <Eye />}
        </Icon>
        <Icon title="删除叠加画面" onClick={remove}>
          <Trash2 />
        </Icon>
        <Icon title="返回剪辑助手" onClick={close}>
          <X />
        </Icon>
      </header>
      <div className="layer-settings">
        <div className="layer-source">
          <button title="定位到叠加画面开头" onClick={() => seek(start)}>
            {asset.poster && <img alt="" src={asset.poster} />}
            <span>{asset.name}</span>
          </button>
          <select
            aria-label="叠加轨道"
            value={layer.track}
            onChange={(e) => update(() => ({ ...layer, track: Number(e.target.value) }))}
          >
            {layerTracks.map((n) => (
              <option value={n} key={n}>
                叠加 {n}
              </option>
            ))}
          </select>
        </div>
        {layer.sticker && (
          <div className="layer-line sticker-intros">
            <strong>入场</strong>
            {stickerIntros.map((style) => (
              <button
                className="layer-center"
                key={style}
                disabled={hidden}
                onClick={() => {
                  clock.pause()
                  if (animated && !window.confirm('应用入场动画将替换这张贴纸的关键帧，可撤销。继续吗？'))
                    return
                  try {
                    const next = stickerIntro(layer, offset, length, rate, style)
                    change({ ...op, layer: next }, start + next.keys!.at(-1)!.time - offset)
                  } catch (e) {
                    error(e)
                  }
                }}
              >
                {style}
              </button>
            ))}
          </div>
        )}
        <div className="layer-line">
          <strong>位置与变换</strong>
          <button
            className="layer-center"
            onClick={() => update(() => layerPose(layer, time, { x: 50, y: 50 }, rate))}
            disabled={locked}
          >
            画面居中
          </button>
          <Icon
            title="重置变换并清除关键帧"
            onClick={() =>
              update(() => ({
                track: layer.track,
                ...(layer.sticker ? { sticker: true } : {}),
                x: 50,
                y: 50,
                scale: layer.sticker ? 28 : 100,
                rotation: 0,
                opacity: 100,
              }))
            }
          >
            <RotateCcw />
          </Icon>
        </div>
        <div className="layer-fields">
          {field('水平', 'x')}
          {field('垂直', 'y')}
          {field('缩放', 'scale')}
          {field('旋转', 'rotation')}
          {field('不透明度', 'opacity')}
          <input
            className="opacity-slider"
            type="range"
            aria-label="不透明度滑块"
            aria-valuetext={Math.round(pose.opacity) + '%'}
            min={0}
            max={100}
            step={1}
            disabled={locked}
            value={pose.opacity}
            onFocus={clock.pause}
            onPointerDown={(e) => {
              if (e.button || !e.isPrimary) return
              clock.pause()
              slider.current = { pointer: e.pointerId, initial: pose.opacity }
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onChange={(e) => {
              const opacity = e.currentTarget.valueAsNumber
              if (!slider.current) return update(() => layerPose(layer, time, { opacity }, rate))
              if (slider.current.cancelled) return
              slider.current.value = opacity
              preview('opacity', opacity)
            }}
            onPointerUp={(e) => {
              if (slider.current?.pointer === e.pointerId) finishSlider(true)
            }}
            onPointerCancel={() => finishSlider(false)}
            onLostPointerCapture={() => finishSlider(false)}
            onBlur={() => finishSlider(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && slider.current) {
                e.stopPropagation()
                slider.current.cancelled = true
                previewLayer(clock, op.id)
              }
            }}
          />
        </div>
        <div className="layer-line">
          <strong>
            关键帧{' '}
            <small title={'当前范围内有 ' + keys.length + ' 个关键帧'}>
              {layer.keys?.length ?? 0} / {maxLayerKeys}
            </small>
          </strong>
          <Icon
            title="上一个关键帧"
            disabled={!previous}
            onClick={() => seek(start + previous!.time - offset)}
          >
            <ChevronLeft />
          </Icon>
          <Icon
            title={current ? '移除关键帧' : '添加关键帧'}
            disabled={!inside || hidden}
            className={current ? 'key-on' : ''}
            onClick={() =>
              update(() => (current ? removeLayerKey(layer, time, rate) : setLayerKey(layer, time, {}, rate)))
            }
          >
            <Diamond />
          </Icon>
          <Icon title="下一个关键帧" disabled={!next} onClick={() => seek(start + next!.time - offset)}>
            <ChevronRight />
          </Icon>
        </div>
        <div className="key-strip">
          <input
            aria-label="叠加画面播放位置"
            aria-valuetext={stamp(time - offset)}
            type="range"
            min="0"
            max="1"
            step="any"
            disabled={!length}
            value={length ? (time - offset) / length : 0}
            onChange={(e) =>
              seek(start + Math.min(Math.max(0, length - 1 / rate), Number(e.target.value) * length))
            }
          />
          {keys.map((k) => (
            <button
              key={k.time}
              title={'定位到 ' + stamp(k.time - offset)}
              aria-label={'定位到关键帧 ' + stamp(k.time - offset)}
              aria-current={k === current || undefined}
              style={{ left: ((k.time - offset) / length) * 100 + '%' }}
              onClick={() => seek(start + k.time - offset)}
              className={k === current ? 'key-on' : ''}
            >
              <Diamond />
            </button>
          ))}
        </div>
        <div className="key-curves" role="group" aria-label="关键帧缓动">
          {curves.map(([easing, name, tip, path]) => (
            <button
              key={easing}
              title={name + ' · ' + tip}
              disabled={!current || hidden}
              aria-pressed={!!current && (current.easing ?? 'linear') === easing}
              onClick={() => {
                if (current && (current.easing ?? 'linear') !== easing)
                  update(() => setLayerEasing(layer, time, easing, rate))
              }}
            >
              <svg aria-hidden="true" viewBox="0 0 28 16">
                <path d={path} />
              </svg>
              {name}
            </button>
          ))}
        </div>
        <small className="layer-note">
          {hidden
            ? '画面已隐藏，点击眼睛图标重新显示'
            : !inside
              ? '播放头在画面外，点击素材名称定位'
              : current
                ? '缓动从当前关键帧持续到下一个关键帧'
                : animated
                  ? '调整画面会自动添加关键帧，点菱形设置缓动'
                  : '先点菱形，再移动播放头并调整画面'}
        </small>
        <div className="layer-line">
          <strong>时间</strong>
          <button
            className="layer-split"
            disabled={hidden || now - start < 1 / rate - 1e-7 || end - now < 1 / rate - 1e-7}
            onClick={split}
          >
            <Scissors />
            分割画面
          </button>
        </div>
        <div className="layer-fields">
          {timing('开始', 'start')}
          {timing('时长', 'length')}
          {(!layer.sticker || asset.gif) && timing('素材入点', 'offset')}
          <span className="layer-end">结束 {stamp(end)}</span>
        </div>
        <small className="layer-note">
          {layer.sticker
            ? asset.gif
              ? 'GIF 按原速循环至贴纸结束。'
              : '贴纸时长可延长到成片末尾。'
            : '开始时间按成片计算，叠加素材静音。'}
        </small>
      </div>
    </section>
  )
}
