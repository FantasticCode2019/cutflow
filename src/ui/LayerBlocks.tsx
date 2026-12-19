import { useLayoutEffect, useRef, type PointerEvent, type RefObject } from 'react'
import { GripVertical } from 'lucide-react'
import { frameTime } from '../core/editClock'
import { nearestSnap, type SnapPoint } from '../core/snapping'
import { scrollSpeed } from '../core/trackDrop'
import type { Asset, Operation } from '../core/types'
import { stamp, type Transport } from './common'

export type LayerCue = { op: Operation; track: number; start: number; end: number }
type ElementRef = RefObject<HTMLDivElement | null>
type Props = {
  layers: LayerCue[]
  tracks: number[]
  assets: Map<string, Asset>
  active?: string
  picked: ReadonlySet<string>
  onPick: (
    e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; detail: number },
    op: Operation,
    otherwise: () => void,
  ) => void
  readOnly: boolean
  lane: ElementRef
  scroll: ElementRef
  pps: number
  duration: number
  fps?: number
  targets: SnapPoint[]
  snapping: boolean
  clock: Transport
  guide: ElementRef
  showGuide: (time: number, label: string, warning?: boolean) => void
  focus: (op: Operation, edit?: boolean) => void
  moveLayer?: (op: Operation, start: number, track: number) => void
}

// Preserve the grab offset. A vertical move must keep its original start
// even when the playhead or another layer is a few pixels away.
export function layerDropPosition(
  cue: Pick<LayerCue, 'start' | 'end'>,
  dx: number,
  pps: number,
  duration: number,
  targets: SnapPoint[],
) {
  const width = cue.end - cue.start
  const limit = Math.max(0, duration - width)
  if (Math.abs(dx) < 4) return { start: cue.start }
  const start = Math.max(0, Math.min(limit, cue.start + dx / pps))
  const left = nearestSnap(targets, start, pps)
  const right = nearestSnap(targets, start + width, pps)
  if (
    right &&
    right.time >= width &&
    (!left || Math.abs(right.time - width - start) < Math.abs(left.time - start))
  )
    return { start: Math.min(limit, right.time - width), hit: right }
  if (left && left.time <= limit) return { start: left.time, hit: left }
  return { start }
}

type Drag = {
  cue: LayerCue
  button: HTMLButtonElement
  pointer: number
  x: number
  y: number
  x0: number
  y0: number
  left: number
  top: number
  alt: boolean
  targets: SnapPoint[]
  frame?: number
  last?: number
}

export function LayerBlocks({
  layers,
  tracks,
  assets,
  active,
  picked,
  onPick,
  readOnly,
  lane,
  scroll,
  pps,
  duration,
  fps,
  targets,
  snapping,
  clock,
  guide,
  showGuide,
  focus,
  moveLayer,
}: Props) {
  const drag = useRef<Drag | null>(null)
  const ghost = useRef<HTMLDivElement>(null)
  // A captured pointer still dispatches a click to its source after a drag.
  const skipClick = useRef(false)

  function finish(cancelled: boolean) {
    const d = drag.current
    if (!d) return
    drag.current = null
    if (d.frame != null) cancelAnimationFrame(d.frame)
    if (cancelled) skipClick.current = true
    delete d.button.dataset.moving
    if (lane.current) delete lane.current.dataset.layerDrag
    if (ghost.current) ghost.current.hidden = true
    if (guide.current) guide.current.hidden = true
    if (cancelled && scroll.current && lane.current) {
      scroll.current.scrollLeft = d.left
      lane.current.scrollTop = d.top
    }
  }
  const cancel = () => finish(true)
  useLayoutEffect(() => {
    function interrupt(e: KeyboardEvent) {
      if (!drag.current) return
      e.stopPropagation()
      if (['Escape', 'Backspace', 'Delete'].includes(e.key)) {
        e.preventDefault()
        cancel()
      }
    }
    window.addEventListener('keydown', interrupt, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', interrupt, true)
      window.removeEventListener('blur', cancel)
      cancel()
    }
  }, [layers, pps, !!moveLayer])

  function down(e: PointerEvent<HTMLButtonElement>, cue: LayerCue) {
    if (drag.current || e.button !== 0 || !e.isPrimary) return
    skipClick.current = false
    e.currentTarget.setPointerCapture(e.pointerId)
    const edges = targets.concat({ time: clock.time, label: '播放头' })
    for (const other of layers) {
      if (other !== cue)
        edges.push({ time: other.start, label: '图层开始' }, { time: other.end, label: '图层结束' })
    }
    drag.current = {
      cue,
      button: e.currentTarget,
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      x0: e.clientX,
      y0: e.clientY,
      left: scroll.current!.scrollLeft,
      top: lane.current!.scrollTop,
      alt: e.altKey,
      targets: edges.sort((a, b) => a.time - b.time),
    }
  }

  // Only existing video rows accept a drop. Effects share the viewport
  // below those rows, but are never valid destinations.
  function locate(d: Drag, now?: number) {
    const box = lane.current!,
      view = scroll.current!
    const bounds = box.getBoundingClientRect(),
      horizontal = view.getBoundingClientRect()
    const y = d.y - bounds.top
    if (y < 0 || y >= box.clientHeight || d.x < horizontal.left || d.x >= horizontal.right) return
    const height = d.button.getBoundingClientRect().height
    if (now != null) {
      const dt = Math.min(32, now - (d.last ?? now - 16)) / 1000
      d.last = now
      const left = view.scrollLeft,
        top = box.scrollTop
      if (Math.abs(d.x - d.x0) >= 4)
        view.scrollLeft += scrollSpeed(d.x - horizontal.left, horizontal.width) * dt
      if (Math.abs(d.y - d.y0) >= 4) {
        const limit = Math.max(0, height * tracks.length - box.clientHeight)
        if (y < 5) box.scrollTop -= dt * 90
        else if (y > box.clientHeight - 5 && top < limit) box.scrollTop = Math.min(limit, top + dt * 90)
      }
      if (view.scrollLeft !== left || box.scrollTop !== top) update(d)
    }
    const row = Math.floor((y + box.scrollTop) / height)
    const track = tracks[row]
    if (!track) return
    const dx = d.x - d.x0 + view.scrollLeft - d.left
    const drop = layerDropPosition(d.cue, dx, pps, duration, snapping && !d.alt ? d.targets : [])
    if (Math.abs(dx) >= 4 && !drop.hit)
      drop.start = frameTime({ duration: Math.max(0, duration - (d.cue.end - d.cue.start)), fps }, drop.start)
    return { row, track, ...drop }
  }

  function update(d: Drag) {
    if (d.frame != null) return
    d.frame = requestAnimationFrame((now) => {
      d.frame = undefined
      if (d !== drag.current) return
      const result = locate(d, now)
      const el = ghost.current!
      el.hidden = !result
      if (!result) {
        guide.current!.hidden = true
        return
      }
      const { row, start, track, hit } = result
      const end = start + d.cue.end - d.cue.start
      const conflict = layers.some(
        (c) => c !== d.cue && c.track === track && c.start < end - 1e-8 && c.end > start + 1e-8,
      )
      el.style.left = start * pps + 'px'
      el.style.width = Math.max(2, (end - start) * pps) + 'px'
      el.style.top = 'calc(var(--effect-height) * ' + row + ')'
      el.classList.toggle('conflict', conflict)
      el.textContent = '叠加 ' + track + ' · ' + stamp(start)
      showGuide(
        hit?.time ?? start,
        conflict ? '叠加 ' + track + ' 已有画面' : hit ? hit.label + ' ' + stamp(hit.time) : el.textContent,
        conflict,
      )
    })
  }

  function move(e: PointerEvent<HTMLButtonElement>) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    if (!skipClick.current && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 4) return
    skipClick.current = true
    if (!moveLayer) return
    d.x = e.clientX
    d.y = e.clientY
    d.alt = e.altKey
    d.button.dataset.moving = ''
    lane.current!.dataset.layerDrag = ''
    update(d)
  }
  function up(e: PointerEvent<HTMLButtonElement>) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    if (!skipClick.current || !moveLayer) return finish(false)
    d.x = e.clientX
    d.y = e.clientY
    d.alt = e.altKey
    const result = locate(d)
    if (!result) return cancel()
    finish(false)
    if (result.track !== d.cue.track || Math.abs(result.start - d.cue.start) > 1e-8)
      moveLayer(d.cue.op, result.start, result.track)
  }

  return (
    <>
      {tracks.map((track, row) => (
        <div
          key={track}
          aria-hidden="true"
          data-layer-track={track}
          style={{ top: 'calc(var(--effect-height) * ' + row + ')' }}
        />
      ))}
      {layers.map((cue) => {
        const { op, start, end, track } = cue
        const name = assets.get(op.assetId!)?.name
        const label = '叠加 ' + track + ' · ' + name + ' · ' + stamp(start) + ' – ' + stamp(end)
        const width = (end - start) * pps
        const offset = op.mediaOffset ?? 0
        const keys = op.layer?.keys?.filter(
          (k) => k.time >= offset - 1e-8 && k.time < offset + end - start - 1e-8,
        )
        const summary = keys?.length ? label + ' · ' + keys.length + ' 个关键帧' : label
        return (
          <button
            key={op.id}
            type="button"
            data-operation
            data-layer-id={op.id}
            className={
              'cue layer-block' +
              (picked.has(op.id) || active === op.id ? ' active' : '') +
              (moveLayer ? ' movable' : '')
            }
            style={{
              left: start * pps,
              width: Math.max(2, width),
              top: 'calc(var(--effect-height) * ' + tracks.indexOf(track) + ')',
            }}
            title={
              summary +
              (moveLayer ? ' · 拖动调整时间或换轨 · Esc 取消' : '') +
              (readOnly ? '' : ' · 双击编辑')
            }
            aria-label={summary}
            aria-pressed={picked.has(op.id) || active === op.id}
            onPointerDown={(e) => down(e, cue)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={cancel}
            onLostPointerCapture={cancel}
            onClick={(e) => {
              if (!e.detail || !skipClick.current) onPick(e, op, () => focus(op))
            }}
            onDoubleClick={() => {
              if (!readOnly && !skipClick.current) focus(op, true)
            }}
            onKeyDown={(e) => {
              if (e.key === ' ') e.stopPropagation()
              if (e.key === 'Enter' && !readOnly) {
                e.preventDefault()
                focus(op, true)
              }
            }}
          >
            {width >= 18 && moveLayer && <GripVertical />}
            {width >= 48 && <span>{name}</span>}
            {width >= 12 &&
              keys?.map((key) => (
                <i
                  key={key.time}
                  className="block-key"
                  aria-hidden="true"
                  style={{
                    left: 'clamp(4px, ' + ((key.time - offset) / (end - start)) * 100 + '%, 100% - 4px)',
                  }}
                />
              ))}
          </button>
        )
      })}
      <div className="layer-ghost" ref={ghost} aria-hidden="true" hidden />
    </>
  )
}
