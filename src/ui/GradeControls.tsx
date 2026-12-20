import { useState, type CSSProperties, type PointerEvent } from 'react'
import { RotateCcw } from 'lucide-react'
import { gradeCurve, gradeFields, type Grade } from '../core/grade'
import { Icon } from './common'
import './gradeControls.css'

type Props = { value: Grade; change: (next: Grade) => void }
const bands = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta'] as const
const channels = ['master', 'red', 'green', 'blue'] as const
const names = { master: '主', red: '红', green: '绿', blue: '蓝', yellow: '黄', cyan: '青', magenta: '洋红' }
const colors = {
  master: '#edf3f5',
  red: '#ff7877',
  yellow: '#ffd55c',
  green: '#78d998',
  cyan: '#6bdce6',
  blue: '#81a4ff',
  magenta: '#e983db',
}
const knots = [25, 50, 75]
const groups = {
  白平衡: ['temperature', 'tint'],
  曲线: channels.flatMap((channel) => knots.map((x) => channel + x)),
  HSL: bands.flatMap((band) => ['Hue', 'Sat', 'Light'].map((s) => band + s)),
}
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const round = (v: number) => Math.round(v * 100) / 100
const accent = (color: string) => ({ '--grade-color': color }) as CSSProperties

function Amount({
  field,
  value,
  change,
  label,
  gradient,
}: Props & { field: string; label?: string; gradient?: string }) {
  const { min, max, step, initial, label: name } = gradeFields[field]
  const [editing, type] = useState<string>()
  const set = (n: number) => change({ ...value, [field]: clamp(n, min, max) })
  const title = field === 'mix' ? '混合强度' : name
  return (
    <div className="grade-amount">
      <span onDoubleClick={() => set(initial)} title="双击还原">
        {label ?? title}
      </span>
      {gradient && (
        <input
          type="range"
          aria-label={'调节' + title}
          data-field={field}
          min={min}
          max={max}
          step={step}
          value={value[field]}
          style={{ '--grade-gradient': gradient } as CSSProperties}
          onChange={(e) => set(e.currentTarget.valueAsNumber)}
          onDoubleClick={() => set(initial)}
        />
      )}
      <input
        type="number"
        aria-label={title}
        data-field={field}
        min={min}
        max={max}
        step="any"
        value={editing ?? round(value[field])}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => type(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.currentTarget.blur()
          }
        }}
        onChange={(e) => {
          const el = e.currentTarget
          const n = el.valueAsNumber
          type(n < min || n > max ? String(clamp(n, min, max)) : el.value)
          if (Number.isFinite(n)) set(n)
        }}
      />
    </div>
  )
}

function Balance({ value, change }: Props) {
  const adjust = (e: PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    if (!el.hasPointerCapture(e.pointerId)) return
    const { left, top, width, height } = el.getBoundingClientRect()
    change({
      ...value,
      temperature: Math.round(clamp((e.clientX - left) / width, 0, 1) * 200 - 100),
      tint: 100 - Math.round(clamp((e.clientY - top) / height, 0, 1) * 200),
    })
  }
  return (
    <>
      <div
        className="grade-pad"
        title="拖动调整色温和色偏，双击还原白平衡"
        onPointerDown={(e) => {
          if (e.button === 0) {
            e.currentTarget.setPointerCapture(e.pointerId)
            adjust(e)
          }
        }}
        onPointerMove={adjust}
        onDoubleClick={() => change({ ...value, temperature: 0, tint: 0 })}
        aria-hidden="true"
      >
        <span>冷</span>
        <span>暖</span>
        <span>洋红</span>
        <span>绿</span>
        <div style={{ left: (value.temperature + 100) / 2 + '%', top: (100 - value.tint) / 2 + '%' }} />
      </div>
      <Amount
        value={value}
        change={change}
        field="temperature"
        gradient="linear-gradient(to right,#76acfa,#dddde3,#f5bb62)"
      />
      <Amount
        value={value}
        change={change}
        field="tint"
        gradient="linear-gradient(to right,#7cd590,#dddde3,#e68cd6)"
      />
    </>
  )
}

function Curves({ value, change }: Props) {
  const [channel, choose] = useState<(typeof channels)[number]>('master')
  const line = Array.from(
    { length: 101 },
    (_, x) => x + ',' + round(100 - gradeCurve(value, channel, x)),
  ).join(' ')
  return (
    <>
      <div role="group" aria-label="曲线通道" className="grade-channels">
        {channels.map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={key === channel}
            style={accent(colors[key])}
            onClick={() => choose(key)}
          >
            {key === 'master' ? '主曲线' : names[key] + '通道'}
          </button>
        ))}
      </div>
      <div className="grade-chart" style={accent(colors[channel])}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line
            x1="0"
            y1="100"
            x2="100"
            y2="0"
            vectorEffect="non-scaling-stroke"
            stroke="#777e8c"
            strokeDasharray="3,4"
          />
          <polyline
            points={line}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {knots.map((x) => {
          const field = channel + x
          const n = value[field]
          const set = (position: number) => change({ ...value, [field]: clamp(position, 0, 100) })
          return (
            <button
              type="button"
              role="slider"
              key={field}
              data-knot={field}
              aria-label={'拖动' + gradeFields[field].label}
              aria-valuenow={round(n)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-orientation="vertical"
              title={'输入 ' + x + '% · 输出 ' + round(n) + '%'}
              style={{ left: x + '%', bottom: n + '%' }}
              onDoubleClick={() => set(x)}
              onKeyDown={(e) => {
                const step = e.shiftKey ? 10 : 1
                if (e.key === 'ArrowUp' || e.key === 'ArrowRight') set(n + step)
                else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') set(n - step)
                else if (e.key === 'Home') set(0)
                else if (e.key === 'End') set(100)
                else return
                e.preventDefault()
              }}
              onPointerDown={(e) => {
                if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                const { bottom, height } = e.currentTarget.parentElement!.getBoundingClientRect()
                set(Math.round(((bottom - e.clientY) * 100) / height))
              }}
            />
          )
        })}
      </div>
      <div className="grade-curve-values">
        {knots.map((x) => (
          <Amount key={channel + x} value={value} change={change} field={channel + x} label={x + '%'} />
        ))}
      </div>
    </>
  )
}

function HSL({ value, change }: Props) {
  const [index, select] = useState(0)
  const band = bands[index]
  const hue = (offset = 0, saturation = 80, lightness = 65) =>
    'hsl(' + (60 * index + offset) + ' ' + saturation + '% ' + lightness + '%)'
  return (
    <>
      <div role="group" aria-label="HSL 色段" className="grade-bands">
        {bands.map((key, i) => (
          <button
            key={key}
            type="button"
            style={accent(colors[key])}
            aria-pressed={i === index}
            onClick={() => select(i)}
          >
            {key === 'magenta' ? names[key] : names[key] + '色'}
          </button>
        ))}
      </div>
      <Amount
        key={band + 'Hue'}
        field={band + 'Hue'}
        label="色相 °"
        value={value}
        change={change}
        gradient={'linear-gradient(to right,' + [hue(-60), hue(), hue(60)].join(',') + ')'}
      />
      <Amount
        key={band + 'Sat'}
        field={band + 'Sat'}
        label="饱和度"
        value={value}
        change={change}
        gradient={'linear-gradient(to right,#a7a7a7,' + hue(0, 100) + ')'}
      />
      <Amount
        key={band + 'Light'}
        field={band + 'Light'}
        label="明度"
        value={value}
        change={change}
        gradient={'linear-gradient(to right,#38383a,' + hue() + ',white)'}
      />
    </>
  )
}

export function GradeControls({ value, change }: Props) {
  const [tab, choose] = useState<keyof typeof groups>('白平衡')
  const modified = (group: keyof typeof groups) =>
    groups[group].some((key) => value[key] !== gradeFields[key].initial)
  const reset = () => {
    const next = { ...value }
    for (const key of groups[tab]) next[key] = gradeFields[key].initial
    change(next)
  }
  return (
    <div className="grade-controls">
      <div className="grade-control-head">
        <div role="group" aria-label="调色工具">
          {(Object.keys(groups) as (keyof typeof groups)[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={key === tab}
              data-modified={modified(key)}
              onClick={() => choose(key)}
            >
              {key}
            </button>
          ))}
        </div>
        <Icon title="重置当前组" disabled={!modified(tab)} onClick={reset}>
          <RotateCcw />
        </Icon>
      </div>
      <div className="grade-control-scroll" key={tab}>
        {tab === '白平衡' ? (
          <Balance value={value} change={change} />
        ) : tab === '曲线' ? (
          <Curves value={value} change={change} />
        ) : (
          <HSL value={value} change={change} />
        )}
      </div>
      <Amount
        value={value}
        change={change}
        field="mix"
        gradient={'linear-gradient(to right,var(--accent) ' + value.mix + '%,var(--edge) ' + value.mix + '%)'}
      />
    </div>
  )
}
