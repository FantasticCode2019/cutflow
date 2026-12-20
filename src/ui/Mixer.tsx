import { useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { Headphones, LockKeyhole, Plus, RotateCcw, Trash2, VolumeX } from 'lucide-react'
import {
  busNames,
  defaultChannel,
  envelope,
  mixGain,
  silenced,
  type AudioBus,
  type MixChannel,
  type Mixer,
  type VolumeKey,
} from '../core/mixer'
import { compile, toOutput } from '../core/timeline'
import type { Asset, Project, Timeline } from '../core/types'
import { Icon, Modal, stamp, type Transport } from './common'
import './mixer.css'

type Props = {
  project: Project
  timeline: Timeline
  clock: Transport
  peaks: Map<string, number[]>
  selection?: [number, number]
  close: () => void
  apply: (mixer: Mixer | undefined, shifts: Record<string, number>) => void
}
const buses = Object.keys(busNames) as AudioBus[]
const clamp = (n: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, n))
const percent = (value: number) => Math.round(value * 100) + '%'
const limit = 64

// Fade inside the selection, retaining the original curve beyond either edge.
function duck(keys: VolumeKey[], range: Props['selection']) {
  if (!range) return
  const [a, b] = range
  const fade = Math.min(0.15, (b - a) / 4)
  if (fade <= 0) return
  const times = new Set([...keys.map((k) => k.time), a, a + fade, b - fade, b])
  return [...times]
    .sort((x, y) => x - y)
    .map((time) => ({
      time,
      gain:
        envelope(keys, time) *
        (time >= a + fade && time <= b - fade ? 0.25 : 1 - 0.75 * clamp(Math.min(time - a, b - time) / fade)),
    }))
}

// Peaks are normalized per source. Map back through trims, speed, loops and
// shifted in-points. Keep the waveform independent of the draft bus fader.
function waveform(bus: AudioBus, t: Timeline, assets: Map<string, Asset>, peaks: Props['peaks']) {
  const spans = bus === 'sound' ? t.clips : t.music.filter((m) => !!m.detached === (bus === 'recording'))
  const bars = new Float32Array(260)
  const probes: ((time: number) => number | undefined)[] = []
  let audio = false
  for (const span of spans) {
    const asset = assets.get(span.assetId)
    if (!asset?.hasAudio || !asset.duration) continue
    audio = true
    const bins = peaks.get(asset.id) ?? asset.peaks
    if (!bins?.length || asset.offline) continue
    const offset = 'in' in span ? span.in : (span.mediaOffset ?? 0)
    const rate = bins.length / asset.duration
    const at = (time: number) => (offset + (time - span.start) * (span.speed ?? 1)) * rate
    const peak = (from: number, until: number) => {
      const first = Math.floor(at(from))
      const end = Math.min(first + bins.length, Math.ceil(at(until)))
      let value = 0
      for (let j = first; j < end; j++)
        value = Math.max(value, bins[bus === 'music' ? j % bins.length : j] ?? 0)
      return value * span.volume
    }
    probes.push((time) =>
      time >= span.start && time < span.end
        ? peak(Math.max(span.start, time - 0.04), Math.min(span.end, time + 0.04))
        : undefined,
    )
    const step = t.duration / bars.length
    for (let i = Math.floor(span.start / step); i < bars.length && i * step < span.end; i++) {
      const value = peak(Math.max(i * step, span.start), Math.min((i + 1) * step, span.end))
      bars[i] = Math.max(bars[i], value)
    }
  }
  const path = Array.from(bars, (v, i) => {
    const h = Math.round(Math.sqrt(v) * 45)
    return h ? 'M' + (i * 3 + 1) + ' ' + (50 - h) + 'v' + h * 2 : ''
  }).join('')
  function level(time: number) {
    let peak: number | undefined
    for (const probe of probes) {
      const value = probe(time)
      if (value !== undefined) peak = Math.max(peak ?? 0, value)
    }
    return peak
  }
  return { path, level, hint: !audio ? '此轨暂无音频' : !probes.length ? '暂无波形数据' : '' }
}

type StripProps = Pick<Props, 'timeline' | 'clock' | 'peaks' | 'selection'> & {
  assets: Map<string, Asset>
  mixer: Mixer
  bus: AudioBus
  locks: AudioBus[]
  time: number
  update: (c: MixChannel) => void
}

function MixerStrip({
  bus,
  locks,
  mixer,
  assets,
  timeline,
  peaks,
  selection,
  clock,
  time,
  update,
}: StripProps) {
  const name = busNames[bus]
  const locked = locks.includes(bus)
  const channel = mixer[bus] ?? defaultChannel()
  const { gain, solo, muted, keys } = channel
  const [picked, pick] = useState(0)
  const drag = useRef<number | undefined>(undefined)
  const duration = timeline.duration
  const wave = useMemo(() => waveform(bus, timeline, assets, peaks), [bus, timeline, assets, peaks])
  const raw = wave.level(time)
  const estimate = raw === undefined ? undefined : clamp(raw * mixGain(mixer, bus, time))
  const lowered = duck(keys, selection)
  const changesLockedBus = (next: MixChannel) =>
    locks.some((b) => silenced(mixer, b) !== silenced({ ...mixer, [bus]: next }, b))
  const toggleSolo = { ...channel, solo: !solo }
  const soloBlocked = changesLockedBus(toggleSolo)
  const point = keys[picked]

  function select(index: number) {
    pick(index)
    if (keys[index]) clock.seek(Math.min(duration, keys[index].time))
  }
  function add(time: number, gain: number) {
    const next = keys.filter((k) => k.time !== time)
    if (locked || next.length >= limit) return
    const key = { time, gain }
    next.push(key)
    next.sort((a, b) => a.time - b.time)
    update({ ...channel, keys: next })
    const index = next.indexOf(key)
    pick(index)
    return index
  }
  function remove() {
    if (locked || !point) return
    update({ ...channel, keys: keys.filter((_, i) => i !== picked) })
    pick(Math.max(0, picked - 1))
  }
  function move(index: number, time: number, gain: number) {
    if (locked || !keys[index]) return
    const before = keys[index - 1]?.time
    const after = keys[index + 1]?.time
    const low = before === undefined ? 0 : before + 0.000001
    const high = after === undefined ? duration : Math.min(duration, after - 0.000001)
    const at = low > high ? keys[index].time : clamp(time, low, high)
    const next = keys.slice()
    next[index] = { time: at, gain: clamp(gain) }
    update({ ...channel, keys: next })
    clock.seek(Math.min(at, duration))
  }
  function pointer(e: PointerEvent<HTMLDivElement>) {
    const el = e.currentTarget
    const down = e.type === 'pointerdown'
    if (!duration || !e.isPrimary || (down ? e.button !== 0 : !el.hasPointerCapture(e.pointerId))) return
    const rect = el.getBoundingClientRect()
    const time = clamp(Math.round(((e.clientX - rect.left) * duration * 100) / rect.width) / 100, 0, duration)
    const gain = Math.round(clamp((rect.bottom - e.clientY) / rect.height) * 100) / 100
    if (down) {
      e.preventDefault()
      el.focus()
      el.setPointerCapture(e.pointerId)
      clock.pause()
      drag.current = undefined
      if (!locked && !e.shiftKey) {
        const index = (e.target as HTMLElement).closest<HTMLElement>('[data-mix-point]')?.dataset.mixPoint
        if (index !== undefined) {
          drag.current = Number(index)
          return select(Number(index))
        }
        drag.current = add(time, gain)
      }
    } else if (drag.current !== undefined) return move(drag.current, time, gain)
    clock.seek(time)
  }

  const line = [
    { time: 0, gain: envelope(keys, 0) },
    ...keys.filter((k) => k.time <= duration),
    { time: duration, gain: envelope(keys, duration) },
  ]
  const x = (time: number) => time / (duration || 1)
  const percentPosition = (at: number) => x(at) * 100 + '%'
  return (
    <section className={'mix-strip mix-' + bus} aria-label={name}>
      <div className="mix-controls">
        <div>
          <b>
            {locked && <LockKeyhole />}
            {name}
          </b>
          <div
            className="mix-level"
            title="播放头附近的相对电平估算"
            role={estimate === undefined ? undefined : 'meter'}
            aria-label={name + '估算电平'}
            aria-valuenow={estimate === undefined ? undefined : Math.round(estimate * 100)}
            aria-valuemax={100}
          >
            <span>
              <span style={{ width: percent(estimate ?? 0) }} />
            </span>
            {estimate === undefined ? '—' : percent(estimate)}
          </div>
        </div>
        <div>
          <input
            type="range"
            aria-label={name + '总音量'}
            min={0}
            max={100}
            value={Math.round(gain * 100)}
            disabled={locked}
            onChange={(e) => update({ ...channel, gain: +e.target.value / 100 })}
          />
          <output>{percent(gain)}</output>
        </div>
        <div>
          <button
            disabled={locked}
            aria-label={name + '静音'}
            aria-pressed={muted}
            onClick={() => update({ ...channel, muted: !muted })}
          >
            <VolumeX />
            静音
          </button>
          <button
            disabled={locked || soloBlocked}
            aria-label={name + '独听'}
            aria-pressed={solo}
            title={soloBlocked ? '独听会改变已锁定轨道的声音' : '仅播放独听轨道'}
            onClick={() => update(toggleSolo)}
          >
            <Headphones />
            独听
          </button>
          <Icon
            title={'重置' + name}
            disabled={locked || changesLockedBus(defaultChannel())}
            onClick={() => {
              update(defaultChannel())
              pick(0)
            }}
          >
            <RotateCcw />
          </Icon>
        </div>
      </div>
      <div
        className="mix-wave"
        aria-label={name + '波形'}
        data-locked={locked || undefined}
        title={locked ? '此轨已锁定，点按仅定位' : undefined}
        role="group"
        tabIndex={0}
        onPointerDown={pointer}
        onPointerMove={pointer}
        onKeyDown={(e) => {
          if (locked || !point) return
          const step = e.shiftKey ? 0.1 : 0.01
          if (e.key === 'Delete' || e.key === 'Backspace') remove()
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
            move(picked, point.time + (e.key === 'ArrowLeft' ? -step : step), point.gain)
          else if (e.key === 'ArrowDown' || e.key === 'ArrowUp')
            move(picked, point.time, point.gain + (e.key === 'ArrowDown' ? -step : step))
          else return
          e.preventDefault()
        }}
      >
        {selection && (
          <span
            className="mix-selection"
            style={{
              left: percentPosition(selection[0]),
              width: percentPosition(selection[1] - selection[0]),
            }}
          />
        )}
        <svg aria-hidden viewBox="0 0 780 100" preserveAspectRatio="none">
          <path d={wave.path} />
          <polyline points={line.map((p) => x(p.time) * 780 + ',' + (1 - p.gain) * 100).join(' ')} />
        </svg>
        {wave.hint && <small>{wave.hint}</small>}
        <span className="mix-position" style={{ left: percentPosition(time) }} />
        {keys.map(
          (key, i) =>
            key.time <= duration && (
              <span
                key={i}
                data-mix-point={i}
                className={i === picked ? 'chosen' : ''}
                title={stamp(key.time) + ' · ' + percent(key.gain)}
                style={{ left: percentPosition(key.time), top: percent(1 - key.gain) }}
              />
            ),
        )}
      </div>
      <div className="mix-points">
        <div>
          <small>
            音量点 {keys.length}/{limit}
          </small>
          <Icon
            title={'在播放头添加' + name + '音量点'}
            disabled={locked || !duration || keys.length >= limit}
            onClick={() => add(time, envelope(keys, time))}
          >
            <Plus />
          </Icon>
          <Icon title={'删除' + name + '音量点'} disabled={locked || !point} onClick={remove}>
            <Trash2 />
          </Icon>
        </div>
        <select
          aria-label={name + '音量点'}
          value={picked}
          disabled={!keys.length}
          onChange={(e) => select(+e.target.value)}
        >
          {!keys.length && <option value={0}>未添加音量点</option>}
          {keys.map((k, i) => (
            <option key={i} value={i}>
              {stamp(k.time)} · {percent(k.gain)}
            </option>
          ))}
        </select>
        <button
          aria-label={name + '压低选区'}
          disabled={locked || !lowered || lowered.length > limit}
          title={
            !lowered
              ? '先在时间线上选择范围'
              : lowered.length > limit
                ? '每轨最多 64 个音量点'
                : '选区内降至原音量的 25%，到结尾恢复'
          }
          onClick={() => {
            if (lowered) {
              update({ ...channel, keys: lowered })
              pick(lowered.findIndex((k) => k.time === selection?.[0]))
            }
          }}
        >
          压低选区
        </button>
      </div>
    </section>
  )
}

export function MixerPanel({ project, timeline, clock, peaks, selection, close, apply }: Props) {
  const time = useSyncExternalStore(clock.subscribe, () => clock.time)
  const [mixer, setMixer] = useState<Mixer>(project.mixer ?? {})
  const assets = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets])
  const locks = buses.filter((b) => project.trackLocks?.includes(b))
  const detached = useMemo(
    () => project.operations.filter((op) => op.kind === 'music' && op.detached && op.status === 'applied'),
    [project.operations],
  )
  const [chosen, choose] = useState(detached[0]?.id)
  const [shifts, setShifts] = useState(new Map<string, number>())
  const [typing, type] = useState<string>()
  const op = detached.find((o) => o.id === chosen)
  const offset = op ? (shifts.get(op.id) ?? op.audioShift ?? 0) : 0
  function shift(seconds: number) {
    if (!op || locks.includes('recording') || !Number.isFinite(seconds)) return
    const next = new Map(shifts)
    const value = Math.round(clamp(seconds, -30, 30) * 100) / 100
    if (value === (op.audioShift ?? 0)) next.delete(op.id)
    else next.set(op.id, value)
    setShifts(next)
  }
  // Reproject from the original in-points. Shifting an already cropped piece
  // would lose audio when moving it back across either edge of the movie.
  const shifted = useMemo(
    () =>
      shifts.size
        ? compile({
            ...project,
            operations: project.operations.map((o) =>
              shifts.has(o.id) ? { ...o, audioShift: shifts.get(o.id) } : o,
            ),
          })
        : timeline,
    [shifts, project, timeline],
  )
  const outside = detached.findIndex(
    (op) => shifts.get(op.id) && !shifted.music.some((take) => take.id === op.id),
  )
  function change(bus: AudioBus, c: MixChannel) {
    const next = { ...mixer }
    if (c.gain === 1 && !c.solo && !c.muted && !c.keys.length) delete next[bus]
    else next[bus] = c
    setMixer(next)
  }
  const range = selection && selection[0] >= 0 && selection[1] <= timeline.duration ? selection : undefined
  const changed = shifts.size > 0 || JSON.stringify(mixer) !== JSON.stringify(project.mixer ?? {})
  return (
    <div className="mix-modal" onKeyDown={(e) => e.stopPropagation()}>
      <Modal title="混音台" close={close}>
        <div className="mix-time">
          <span>
            {stamp(time)} / {stamp(timeline.duration)}
          </span>
          <input
            aria-label="混音台播放头"
            type="range"
            min={0}
            max={timeline.duration}
            step={0.01}
            value={time}
            onChange={(e) => {
              clock.pause()
              clock.seek(+e.target.value)
            }}
          />
          <small>{range ? '选区 ' + stamp(range[0]) + ' – ' + stamp(range[1]) : '未选择时间范围'}</small>
        </div>
        <small className="mix-help">
          点按波形添加音量点，拖动调整时间和音量，按 Delete 删除。按住 Shift
          点按仅定位。电平按播放头附近的波形估算。
        </small>
        {buses.map((bus) => (
          <MixerStrip
            key={bus}
            bus={bus}
            locks={locks}
            mixer={mixer}
            assets={assets}
            timeline={bus === 'recording' ? shifted : timeline}
            peaks={peaks}
            selection={range}
            time={time}
            clock={clock}
            update={(c) => change(bus, c)}
          />
        ))}
        {op && (
          <fieldset className="mix-shift" disabled={locks.includes('recording')}>
            <b>分离音频偏移</b>
            <select
              aria-label="选择分离音频"
              value={chosen}
              onChange={(e) => {
                choose(e.target.value)
                type(undefined)
              }}
            >
              {detached.map((o, i) => (
                <option key={o.id} value={o.id}>
                  {i + 1}. {assets.get(o.assetId!)?.name} · {stamp(toOutput(timeline, o.start))}
                </option>
              ))}
            </select>
            <button disabled={offset <= -30} onClick={() => shift(offset - 0.01)}>
              提前 0.01 秒
            </button>
            <input
              type="number"
              min={-30}
              max={30}
              step={0.01}
              aria-label="分离音频偏移秒数"
              title="负数提前，正数延后，最多 30 秒"
              value={typing ?? offset.toFixed(2)}
              onChange={(e) => {
                type(e.target.value)
                shift(+e.target.value)
              }}
              onBlur={() => type(undefined)}
            />
            <span>秒</span>
            <button disabled={offset >= 30} onClick={() => shift(offset + 0.01)}>
              延后 0.01 秒
            </button>
            <button disabled={!offset} onClick={() => shift(0)}>
              对齐画面
            </button>
          </fieldset>
        )}
        <footer>
          {outside !== -1 ? (
            <small role="alert">第 {outside + 1} 段分离音频超出成片范围，请减小偏移。</small>
          ) : (
            <small>应用后可在时间线上试听，支持撤销。</small>
          )}
          <button className="secondary" onClick={close}>
            取消
          </button>
          <button
            className="primary"
            disabled={!changed || outside !== -1}
            onClick={() => apply(Object.keys(mixer).length ? mixer : undefined, Object.fromEntries(shifts))}
          >
            应用混音
          </button>
        </footer>
      </Modal>
    </div>
  )
}
