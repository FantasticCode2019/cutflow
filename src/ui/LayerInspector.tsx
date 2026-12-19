import { useEffect, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Diamond,
  Eye,
  EyeOff,
  Layers,
  RotateCcw,
  Scissors,
  Trash2,
  X,
} from 'lucide-react'
import { layerSpan, placeLayer, type LayerOp } from '../core/layerEditing'
import { keyAt, layerPose, layerPosition, layerTracks, setLayerKey } from '../core/layers'
import type { Asset, Timeline, VideoLayer } from '../core/types'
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
  error: (e: unknown) => void
}

// Local text while typing, then a single history entry on Enter or focus loss.
function Field({
  name,
  value,
  unit = '%',
  set,
  pause,
}: {
  name: string
  value: number
  unit?: string
  set: (value: number) => void
  pause: () => void
}) {
  const [draft, edit] = useState<string>()
  const shown = String(+value.toFixed(3))
  return (
    <label className="layer-value">
      <span>{name}</span>
      <input
        type="number"
        aria-label={name}
        value={draft ?? shown}
        step="any"
        onFocus={pause}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            edit(undefined)
          }
        }}
        onBlur={() => {
          edit(undefined)
          if (draft && draft !== shown && Number.isFinite(Number(draft))) set(Number(draft))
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
  error,
}: Props) {
  const [now, display] = useState(clock.time)
  useEffect(() => clock.subscribe(display), [clock])
  const { layer } = op
  const hidden = op.status === 'disabled'
  const { start, end, offset, length } = layerSpan(t, op, asset)
  const inside = now >= start - 1e-8 && now < end
  const time = offset + Math.max(0, Math.min(length, now - start))
  const point = layerPosition(layer, time)
  const keys = (layer.keys ?? []).filter((k) => k.time >= offset - 1e-8 && k.time < offset + length - 1e-8)
  const current = inside && keyAt(layer, time)
  const previous = keys.findLast((k) => k.time < offset + now - start - 1 / 60)
  const next = keys.find((k) => k.time > offset + now - start + 1 / 60)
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
  function key() {
    update(() => {
      if (!current) return setLayerKey(layer, time)
      const rest = layer.keys!.filter((k) => k !== current)
      return { ...layer, ...point, keys: rest.length ? rest : undefined }
    })
  }
  function field(name: string, prop: 'x' | 'y' | 'scale' | 'rotation' | 'opacity') {
    const position = prop === 'x' || prop === 'y'
    const value = position ? point[prop] : layer[prop]
    return (
      <Field
        name={name}
        value={value}
        pause={clock.pause}
        unit={prop === 'rotation' ? '°' : '%'}
        set={(n) => {
          if (position && !inside && layer.keys?.length)
            return error('请将播放头移到叠加画面内，再调整关键帧位置')
          update(() =>
            prop === 'opacity' ? { ...layer, opacity: n } : layerPose(layer, time, { [prop]: n }),
          )
        }}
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
    <section className="layer-inspector pane" aria-label="叠加画面属性">
      <header>
        <h2>
          <Layers />
          叠加画面
        </h2>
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
        <div className="layer-line">
          <strong>位置与变换</strong>
          <Icon
            title="重置变换并清除位置关键帧"
            onClick={() =>
              update(() => ({ track: layer.track, x: 50, y: 50, scale: 100, rotation: 0, opacity: 100 }))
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
          <button
            className="layer-center"
            onClick={() => update(() => layerPose(layer, time, { x: 50, y: 50 }))}
            disabled={!!layer.keys?.length && !inside}
          >
            画面居中
          </button>
        </div>
        <div className="layer-line">
          <strong>位置关键帧</strong>
          <Icon
            title="上一个位置关键帧"
            disabled={!previous}
            onClick={() => seek(start + previous!.time - offset)}
          >
            <ChevronLeft />
          </Icon>
          <Icon
            title={current ? '移除位置关键帧' : '添加位置关键帧'}
            disabled={!inside || hidden}
            className={current ? 'key-on' : ''}
            onClick={key}
          >
            <Diamond />
          </Icon>
          <Icon title="下一个位置关键帧" disabled={!next} onClick={() => seek(start + next!.time - offset)}>
            <ChevronRight />
          </Icon>
        </div>
        <div className="key-strip">
          <input
            aria-label="叠加画面播放位置"
            type="range"
            min="0"
            max="1"
            step="any"
            disabled={!length}
            value={length ? (time - offset) / length : 0}
            onChange={(e) =>
              seek(start + Math.min(Math.max(0, length - 1 / 30), Number(e.target.value) * length))
            }
          />
          {keys.map((k) => (
            <button
              key={k.time}
              title={'定位到 ' + stamp(k.time - offset)}
              style={{ left: ((k.time - offset) / length) * 100 + '%' }}
              onClick={() => seek(start + k.time - offset)}
              className={k === current ? 'key-on' : ''}
            >
              <Diamond />
            </button>
          ))}
        </div>
        <small className="layer-note">
          {hidden
            ? '画面已隐藏，点击眼睛图标重新显示'
            : !inside
              ? '播放头在画面外，点击素材名称定位'
              : keys.length
                ? '移动画面可自动添加关键帧，两点间匀速移动'
                : '点菱形记录位置，移动播放头后拖动画面'}
        </small>
        <div className="layer-line">
          <strong>时间</strong>
          <button
            className="layer-split"
            disabled={hidden || now - start < 1 / 30 - 1e-7 || end - now < 1 / 30 - 1e-7}
            onClick={split}
          >
            <Scissors />
            分割画面
          </button>
        </div>
        <div className="layer-fields">
          {timing('开始', 'start')}
          {timing('时长', 'length')}
          {timing('素材入点', 'offset')}
          <span className="layer-end">结束 {stamp(end)}</span>
        </div>
        <small className="layer-note">开始时间按成片计算，叠加素材静音。</small>
      </div>
    </section>
  )
}
