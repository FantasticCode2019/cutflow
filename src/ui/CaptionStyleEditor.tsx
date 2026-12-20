import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Trash2 } from 'lucide-react'
import {
  captionFonts,
  captionPresets,
  captionRanges,
  captionSpeaker,
  defaultCaptionStyle,
  validateCaptionStyle,
  type CaptionPreset,
  type CaptionScope,
  type CaptionStyle,
} from '../core/captionStyle'
import { frameSize } from '../core/frameSize'
import { sourceSpans } from '../core/sequence'
import type { Operation, Project } from '../core/types'
import { wordCaptions } from '../core/wordCaptions'
import { paint } from './captionPaint'
import { Icon } from './common'
import './captionStyleEditor.css'

const storage = 'cutflow-caption-presets-v1'
function readPresets(): CaptionPreset[] {
  try {
    const saved = JSON.parse(localStorage.getItem(storage) || '[]')
    if (!Array.isArray(saved)) return []
    return saved.filter((item) => {
      try {
        validateCaptionStyle(item.style)
        return typeof item.name === 'string' && !!item.name.trim() && item.name.length <= 30
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
}

type EditStyle = (style?: CaptionStyle) => void
function Presets({ draft, change }: { draft: Operation; change: EditStyle }) {
  const [custom, setCustom] = useState(readPresets)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const all = [...custom, ...captionPresets]
  const selected = all.findIndex(({ style }) =>
    (Object.keys(style) as (keyof CaptionStyle)[]).every((key) => style[key] === draft.captionStyle?.[key]),
  )
  const title = name.trim()
  function save(presets: CaptionPreset[]) {
    try {
      localStorage.setItem(storage, JSON.stringify(presets))
      setCustom(presets)
      setError('')
      setName('')
    } catch {
      setError('本机无法保存预设，当前字幕仍可应用。')
    }
  }
  function add() {
    if (!title) return
    const style = draft.captionStyle ?? defaultCaptionStyle(draft.emphasis)
    save([{ name: title, style }, ...custom.filter((item) => item.name !== title)])
    change(style)
  }
  return (
    <div className="caption-presets">
      <div>
        <label>
          字幕预设
          <select
            aria-label="字幕预设"
            value={draft.captionStyle ? selected : 'default'}
            onChange={(e) => change(all[Number(e.target.value)]?.style)}
          >
            <option value="default">默认字幕</option>
            <option value="-1" disabled>
              自定义
            </option>
            <optgroup label="内置预设">
              {captionPresets.map((item, i) => (
                <option key={item.name} value={i + custom.length}>
                  {item.name}
                </option>
              ))}
            </optgroup>
            {!!custom.length && (
              <optgroup label="我的预设">
                {custom.map((item, i) => (
                  <option key={item.name} value={i}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <Icon
          title="删除所选本机预设"
          disabled={!custom[selected]}
          onClick={() => save(custom.filter((_, i) => i !== selected))}
        >
          <Trash2 />
        </Icon>
      </div>
      <div>
        <input
          aria-label="字幕预设名称"
          placeholder="输入预设名称"
          value={name}
          maxLength={30}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              add()
            }
          }}
        />
        <button
          type="button"
          className="secondary"
          disabled={!title}
          onClick={add}
          title="保存在本机，可跨工程使用"
        >
          {custom.some((item) => item.name === title) ? '更新预设' : '保存预设'}
        </button>
      </div>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}

type Position = { x: number; y: number }
function point(e: PointerEvent<HTMLCanvasElement>) {
  const { left, top, width, height } = e.currentTarget.getBoundingClientRect()
  return { x: ((e.clientX - left) * 100) / width, y: ((e.clientY - top) * 100) / height }
}
const percent = (value: number) => Math.min(100, Math.max(0, Math.round(value * 10) / 10))

function Placement({ project, draft, change }: { project: Project; draft: Operation; change: EditStyle }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const delta = useRef<Position>(null)
  const center = useRef<Position>(null)
  const style = draft.captionStyle ?? defaultCaptionStyle(draft.emphasis)
  const { width, height } = frameSize(project, 720)
  const sources = useMemo(() => sourceSpans(project), [project])
  const poster = sources.find((s) => draft.start >= s.start && draft.start < s.end)?.asset.poster
  const caption = useMemo(() => wordCaptions(project.operations), [project.operations])
  const text = draft.text?.trim() ? caption(draft) : '在这里输入字幕'
  useLayoutEffect(() => {
    center.current = paint(canvas.current!, text, draft.emphasis, 9, draft.captionStyle) ?? style
  }, [text, draft.emphasis, draft.captionStyle, style, width, height])

  function move(e: PointerEvent<HTMLCanvasElement>) {
    if (!delta.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const { x, y } = point(e)
    change({ ...style, x: percent(x + delta.current.x), y: percent(y + delta.current.y) })
  }

  return (
    <>
      <div className="caption-stage">
        <div style={{ width: 'min(100%, calc(var(--caption-stage-height) * ' + width / height + '))' }}>
          {poster && <img src={poster} alt="" draggable={false} />}
          <canvas
            aria-label="字幕位置示意图"
            ref={canvas}
            width={width}
            height={height}
            onPointerDown={(e) => {
              if (e.button !== 0 || !e.isPrimary) return
              const { x, y } = point(e)
              const at = center.current ?? style
              delta.current = { x: at.x - x, y: at.y - y }
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onPointerMove={move}
            onLostPointerCapture={() => {
              delta.current = null
            }}
          />
          {draft.captionStyle && <span style={{ inset: style.safeArea + '%' }} />}
        </div>
      </div>
      <div className="caption-hint">素材示意图 · 拖动调整位置{draft.captionStyle && ' · 虚线内为安全区'}</div>
    </>
  )
}

type Props = {
  project: Project
  draft: Operation
  patch: (fields: Partial<Operation>) => void
  scope: CaptionScope
  setScope: (scope: CaptionScope) => void
  children: ReactNode
}

export function CaptionStyleEditor({ project, draft, patch, scope, setScope, children }: Props) {
  const style = draft.captionStyle ?? defaultCaptionStyle(draft.emphasis)
  const change: EditStyle = (captionStyle) => patch({ captionStyle })
  const speaker = captionSpeaker(project, draft)
  function slider(key: keyof typeof captionRanges, label: string, unit: string, step = 1) {
    const [min, max] = captionRanges[key]
    return (
      <label className="caption-slider">
        {label}
        <input
          aria-label={label}
          type="range"
          min={min}
          max={max}
          step={step}
          value={style[key]}
          onChange={(e) => change({ ...style, [key]: e.target.valueAsNumber })}
        />
        <output>
          {style[key]}
          {unit}
        </output>
      </label>
    )
  }
  function color(key: 'color' | 'strokeColor' | 'backgroundColor', label: string) {
    return (
      <label>
        {label}
        <input
          type="color"
          aria-label={label}
          value={style[key]}
          onChange={(e) => change({ ...style, [key]: e.target.value })}
        />
      </label>
    )
  }
  return (
    <div className="caption-editor">
      <div>
        <Placement project={project} draft={draft} change={change} />
        {children}
      </div>
      <div className="caption-style">
        <Presets draft={draft} change={change} />
        <div className="caption-colors">
          <label>
            字体
            <select
              aria-label="字体"
              value={style.font}
              onChange={(e) => change({ ...style, font: e.target.value as CaptionStyle['font'] })}
            >
              {Object.entries(captionFonts).map(([id, label]) => (
                <option value={id} key={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {color('color', '文字颜色')}
          {color('strokeColor', '描边颜色')}
          {color('backgroundColor', '背景颜色')}
        </div>
        <div title="字号和描边按画面短边为 1080 像素换算">
          {slider('size', '字号', ' px')}
          {slider('strokeWidth', '描边宽度', ' px')}
          {slider('backgroundOpacity', '背景不透明度', '%')}
          {slider('lineHeight', '行距', ' 倍', 0.01)}
        </div>
        <div>
          {slider('x', '水平位置', '%', 0.1)}
          {slider('y', '垂直位置', '%', 0.1)}
          {slider('safeArea', '安全区', '%')}
        </div>
        <label className="caption-scope">
          样式应用到
          <select
            aria-label="样式应用到"
            value={scope}
            onChange={(e) => setScope(e.target.value as CaptionScope)}
          >
            <option value="single">仅此句</option>
            <option value="speaker" disabled={!speaker}>
              同一说话人{speaker ? ' · ' + speaker : ' · 未关联'}
            </option>
            <option value="all">全片字幕</option>
          </select>
        </label>
        <div className="caption-hint">只同步样式和位置。文字、时间和弹入效果仅修改本句。</div>
      </div>
    </div>
  )
}
