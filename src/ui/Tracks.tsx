import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Blend,
  Captions,
  Clapperboard,
  Clock3,
  RotateCcw,
  FileAudio2,
  Film,
  GripVertical,
  Layers,
  Magnet,
  Music2,
  AudioLines,
  Scissors,
  Trash2,
  Undo2,
  Redo2,
  Gauge,
  Volume2,
  Minus,
  Plus,
  Proportions,
  Type,
  ZoomIn,
  X,
} from 'lucide-react'
import type { Asset, Clip, Operation, Project, Timeline } from '../core/types'
import { describe, Icon, stamp, Transport } from './common'
import { cutMarkers } from '../core/silenceMarkers'
import { nearestSnap, snapPoints } from '../core/snapping'
import { edgeTrim, frame, type TrimEdge } from '../core/edgeTrim'
import { checkDetach } from '../core/detach'
import { audioLanes } from '../core/recordingPlayback'
import { useTrackDrop } from './useTrackDrop'
import { LayerBlocks, type LayerCue } from './LayerBlocks'
import './effects.css'
import './trackEditing.css'
import './silenceMarkers.css'

export type Range = [number, number]
type Props = {
  project: Project
  timeline: Timeline
  clock: Transport
  compared?: boolean
  original: boolean
  selected?: Clip
  op?: Operation
  batchId?: string
  select: (c?: Clip) => void
  range?: Range
  mark: (range?: Range) => void
  trimRange?: (range: Range) => void
  moveClip?: (from: number, before: number) => void
  insertClip?: (assetId: string, before: number) => void
  detach?: (clip: Clip) => void
  moveLayer?: (op: Operation, start: number, track: number) => void
  focus: (o: Operation, edit?: boolean) => void
  modify: (kind: Operation['kind']) => void
  undo?: () => void
  redo?: () => void
  peaks: Map<string, number[]>
  strips: Map<string, string>
  pause: () => void
}

type Effect = { op: Operation; start: number; end: number; row: number }
type Trim = { clip: Clip; edge: TrimEdge; initialTime: number }

function effectLayout(t: Timeline, operations: Map<string, Operation>) {
  const cues: Effect[] = []
  const layers: LayerCue[] = []
  for (const clip of t.clips) {
    if (clip.motion == null) continue
    const id = clip.opIds.find((id) => operations.get(id)?.kind === 'motion')
    if (!id) continue
    // Volume and speed boundaries may split a single motion into several clips.
    const last = cues.at(-1)
    if (last?.op.id === id && last.end === clip.start) last.end = clip.end
    else cues.push({ op: operations.get(id)!, start: clip.start, end: clip.end, row: 0 })
  }
  for (const { id, start, end } of [
    ...(t.overlays ?? []),
    ...(t.fades ?? []),
    ...(t.effects ?? []),
    ...(t.transitions ?? []),
  ]) {
    const op = operations.get(id)
    if (op?.layer) layers.push({ op, start, end, track: op.layer.track })
    else if (op) cues.push({ op, start, end, row: 0 })
  }

  const tracks = [...new Set(layers.map((cue) => cue.track))].sort((a, b) => b - a)
  // Stack overlapping cues so even short fades remain selectable over a long overlay.
  const ends: number[] = []
  for (const cue of cues.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const free = ends.findIndex((end) => end <= cue.start)
    const row = free === -1 ? ends.length : free
    ends[row] = cue.end
    cue.row = tracks.length + row
  }
  return { cues, layers, tracks, depth: tracks.length + ends.length }
}

const Thumbnails = memo(function Thumbnails({
  strip,
  asset,
  clip,
}: {
  strip: string
  asset: Asset
  clip: Clip
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!,
      ctx = canvas.getContext('2d')!
    const bitmap = new Image()
    const draw = () => {
      const count = Math.max(
        1,
        Math.min(96, Math.ceil(canvas.clientWidth / Math.max(1, (canvas.clientHeight * 16) / 9))),
      )
      canvas.width = count * 128
      canvas.height = 72
      if (!bitmap.naturalWidth) return
      for (let i = 0; i < count; i++) {
        const point = clip.in + ((clip.out - clip.in) * (i + 0.5)) / count
        const tile = Math.max(0, Math.min(7, Math.floor((point / asset.duration) * 8)))
        ctx.drawImage(bitmap, tile * 128, 0, 128, 72, i * 128, 0, 128, 72)
      }
    }
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    bitmap.onload = draw
    bitmap.src = strip
    return () => {
      observer.disconnect()
      bitmap.onload = null
    }
  }, [asset, clip, strip])
  return <canvas ref={ref} />
})
function Wave({ asset, clip, peaks }: { asset: Asset; clip: Clip; peaks?: number[] }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!,
      ctx = canvas.getContext('2d')!
    function draw() {
      canvas.width = Math.max(1, Math.min(canvas.clientWidth * 2, 8192))
      canvas.height = 72
      if (!peaks?.length) return
      ctx.fillStyle = getComputedStyle(canvas).color
      const start = (clip.in / asset.duration) * peaks.length
      const span = ((clip.out - clip.in) / asset.duration) * peaks.length
      for (let x = 0; x < canvas.width; x += 5) {
        const begin = Math.floor(start + (span * x) / canvas.width),
          end = Math.ceil(start + (span * (x + 5)) / canvas.width)
        let peak = 0
        for (let i = begin; i < end; i++) peak = Math.max(peak, peaks[i] ?? 0)
        const h = Math.min(34, Math.max(1, Math.sqrt(peak) * 32 * clip.volume))
        ctx.fillRect(x, 36 - h, 3, 2 * h)
      }
    }
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [asset, clip, peaks])
  return <canvas ref={ref} />
}

export function Tracks({
  project: p,
  timeline: t,
  clock,
  original,
  compared,
  op,
  batchId,
  selected,
  select,
  range,
  mark,
  trimRange,
  moveClip,
  insertClip,
  detach,
  moveLayer,
  focus,
  modify,
  undo,
  redo,
  peaks,
  strips,
  pause,
}: Props) {
  const scroll = useRef<HTMLDivElement>(null),
    content = useRef<HTMLDivElement>(null),
    effectsLane = useRef<HTMLDivElement>(null),
    effectLabels = useRef<HTMLDivElement>(null),
    head = useRef<HTMLDivElement>(null),
    guide = useRef<HTMLDivElement>(null),
    preview = useRef<HTMLDivElement>(null)
  const [snapping, setSnapping] = useState(true)
  const targets = useMemo(() => snapPoints(t), [t])
  const [zoom, setZoom] = useState(1),
    [width, setWidth] = useState(1000)
  const drag = useRef<{
    pointer: number
    start: number
    mode: 'range' | 'seek' | Trim
    x: number
    latestX: number
    alt: boolean
    moved?: boolean
    frame?: number
  } | null>(null)
  const length = t.duration || 10
  const pps = ((width - 22) * zoom) / length
  const assetById = useMemo(() => new Map(p.assets.map((a) => [a.id, a])), [p.assets])
  const readOnly = !!(original || compared)
  const canEdit = !!t.duration && !readOnly
  const canMove = canEdit && !!moveClip && t.clips.length > 1
  const selectedIndex = canEdit && !range && selected ? t.clips.indexOf(selected) : -1
  const detachable = useMemo(() => {
    if (!selected || selectedIndex < 0) return
    try {
      checkDetach(p, t, selected)
      return selected
    } catch {
      return
    }
  }, [p, t, selected, selectedIndex])
  function pauseEditing() {
    pause()
    clock.pause()
  }
  function shiftClip(before: number) {
    pauseEditing()
    moveClip?.(selectedIndex, before)
  }
  const drop = useTrackDrop({
    timeline: t,
    assets: assetById,
    scroll,
    pps,
    pause: pauseEditing,
    grab: (index) => {
      select(t.clips[index])
      mark()
    },
    moveClip: canMove ? moveClip : undefined,
    insertClip: readOnly ? undefined : insertClip,
  })
  const step =
    [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600].find((s) => s * pps > 74) ?? 7200
  useLayoutEffect(() => {
    const el = scroll.current!
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(
    () =>
      clock.subscribe((time) => {
        const el = scroll.current!,
          x = time * pps
        head.current!.style.transform = `translateX(${x}px)`
        if (
          !drag.current &&
          !drop.active.current &&
          !effectsLane.current?.hasAttribute('data-layer-drag') &&
          (x > el.scrollLeft + el.clientWidth - 4 || x < el.scrollLeft)
        )
          el.scrollLeft = Math.max(0, x - el.clientWidth * 0.25)
      }),
    [clock, pps],
  )
  const position = (start: number, end: number): CSSProperties => ({
    left: start * pps,
    width: Math.max((end - start) * pps, 2),
  })
  function showGuide(time: number, label: string, trimming = false) {
    const el = guide.current!
    el.hidden = false
    el.classList.toggle('trimming', trimming)
    const px = time * pps
    const view = scroll.current!
    el.style.transform = `translateX(${px}px)`
    el.classList.toggle('before', px - view.scrollLeft > view.clientWidth - (trimming ? 240 : 155))
    el.firstElementChild!.textContent = label
  }
  function at(x: number, alt: boolean) {
    const raw = Math.max(0, Math.min(t.duration, (x - content.current!.getBoundingClientRect().left) / pps))
    const hit = snapping && !alt && nearestSnap(targets, raw, pps)
    if (!hit) {
      guide.current!.hidden = true
      return raw
    }
    showGuide(hit.time, hit.label + ' ' + stamp(hit.time))
    return hit.time
  }
  function finishDrag() {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame)
    drag.current = null
    if (guide.current) guide.current.hidden = true
    if (preview.current) preview.current.hidden = true
  }
  function cancelDrag() {
    const mode = drag.current?.mode
    finishDrag()
    if (typeof mode === 'object') clock.seek(mode.initialTime)
  }
  useLayoutEffect(() => {
    const interrupt = (e: KeyboardEvent) => {
      if (typeof drag.current?.mode !== 'object') return
      if (e.key === 'Escape' || e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        e.stopPropagation()
        cancelDrag()
      }
    }
    window.addEventListener('keydown', interrupt, true)
    window.addEventListener('blur', cancelDrag)
    return () => {
      window.removeEventListener('keydown', interrupt, true)
      window.removeEventListener('blur', cancelDrag)
      finishDrag()
    }
  }, [t, pps, clock])
  function down(e: PointerEvent<HTMLDivElement>) {
    if (!t.duration || e.button !== 0 || drag.current || drop.active.current) return
    const target = e.target as HTMLElement
    if (target.closest('[data-operation]')) return
    const clip = target.closest<HTMLElement>('[data-clip]')
    const current = clip ? t.clips[Number(clip.dataset.clip)] : undefined
    const edge = target.closest<HTMLElement>('[data-trim]')?.dataset.trim
    const seek = readOnly || !!target.closest('.ruler,.head')
    pauseEditing()
    e.currentTarget.setPointerCapture(e.pointerId)
    const pointer = { pointer: e.pointerId, x: e.clientX, latestX: e.clientX, alt: e.altKey }
    if (!seek && trimRange && current && (edge === 'start' || edge === 'end')) {
      const start = current[edge]
      const mode = { clip: current, edge, initialTime: clock.time } satisfies Trim
      drag.current = { ...pointer, start, mode }
      showGuide(start, edge === 'start' ? '向右拖动裁剪片头' : '向左拖动裁剪片尾', true)
      return
    }
    const start = at(e.clientX, e.altKey)
    if (!seek) {
      select(current)
      mark()
    }
    drag.current = { ...pointer, start, mode: seek ? 'seek' : 'range' }
    clock.seek(start)
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    // Keep one scheduled frame even if input arrives faster than display refresh.
    d.latestX = e.clientX
    d.alt = e.altKey
    d.moved ||= Math.abs(e.clientX - d.x) > 3
    if (d.frame !== undefined) return
    d.frame = requestAnimationFrame(() => {
      if (d !== drag.current) return
      d.frame = undefined
      const x = d.latestX
      const time = at(x, d.alt)
      if (typeof d.mode === 'object') {
        const result = edgeTrim(t, d.mode.clip, d.mode.edge, time, x - d.x)
        const el = preview.current!
        el.hidden = typeof result === 'string'
        if (typeof result === 'string') return showGuide(time, result, true)
        const [from, until] = result
        el.style.left = from * pps + 'px'
        el.style.width = (until - from) * pps + 'px'
        const hit = guide.current!.hidden ? '' : guide.current!.textContent + ' · '
        showGuide(time, hit + '裁去 ' + stamp(until - from), true)
      }
      if (d.mode === 'range' && d.moved)
        mark(time === d.start ? undefined : [Math.min(time, d.start), Math.max(time, d.start)])
      // Snap holds and motion along the same X must not resync every decoder.
      if (clock.time !== time) clock.seek(time)
    })
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    const time = at(e.clientX, e.altKey)
    if (typeof d.mode === 'object') {
      // Pointer capture also delivers releases outside the tracks. Dropping
      // the handle over another panel should cancel, never trim.
      const bounds = scroll.current!.getBoundingClientRect()
      if (
        e.clientX < bounds.left ||
        e.clientX > bounds.right ||
        e.clientY < bounds.top ||
        e.clientY > bounds.bottom
      )
        return cancelDrag()
      const cut = edgeTrim(t, d.mode.clip, d.mode.edge, time, e.clientX - d.x)
      if (typeof cut === 'string' || !trimRange || readOnly) return cancelDrag()
      finishDrag()
      clock.seek(time)
      trimRange(cut)
      return
    }
    const moved = Math.abs(e.clientX - d.x) > 3
    if (d.mode === 'range' && (d.moved || moved)) {
      if (moved && time !== d.start) mark([Math.min(time, d.start), Math.max(time, d.start)])
      else {
        // A short drag can snap both ends to the same edge. Do not leave
        // a whole clip selected when the user meant to select a range.
        mark()
        select()
      }
    }
    // Apply the release immediately if it overtook the pending frame.
    if (clock.time !== time) clock.seek(time)
    finishDrag()
  }
  const opById = useMemo(() => new Map(p.operations.map((o) => [o.id, o])), [p.operations])
  const soundRows = useMemo(() => {
    const lanes = audioLanes(t.music.filter((cue) => cue.detached))
    const rows = lanes.map((cues, i) => ({
      label: lanes.length > 1 ? '分离 ' + (i + 1) : '分离音频',
      Symbol: FileAudio2,
      cues,
      detached: true,
    }))
    const music = t.music.filter((cue) => !cue.detached)
    if (music.length || !rows.length)
      rows.push({ label: '音乐', Symbol: Music2, cues: music, detached: false })
    return rows
  }, [t.music])
  const effects = useMemo(() => effectLayout(t, opById), [t, opById])
  const showEffects = effects.depth > 0
  const hasLayers = effects.tracks.length > 0
  function syncLabels() {
    if (effectLabels.current && effectsLane.current)
      effectLabels.current.scrollTop = effectsLane.current.scrollTop
  }
  useLayoutEffect(() => {
    const lane = effectsLane.current
    const cue = lane?.querySelector<HTMLButtonElement>('.active')
    if (lane && cue) {
      if (cue.offsetTop < lane.scrollTop) lane.scrollTop = cue.offsetTop
      else if (cue.offsetTop + cue.offsetHeight > lane.scrollTop + lane.clientHeight)
        lane.scrollTop = cue.offsetTop + cue.offsetHeight - lane.clientHeight
    }
    syncLabels()
  }, [showEffects, effects, op, soundRows.length])
  const cuts = useMemo(
    () => cutMarkers(p.operations, t, batchId, original),
    [p.operations, t, batchId, original],
  )
  const active = (c: Clip) => (c === selected || (op && c.opIds.includes(op.id)) ? ' active' : '')
  const controls = [
    ['split', '在播放头处分割 S', Scissors],
    ['cut', '删除所选区域或片段 ⌫', Trash2],
    ['speed', '变速', Gauge],
    ['volume', '原声音量', Volume2],
    ['zoom', '画面缩放', ZoomIn],
    ['caption', '添加字幕 T', Type],
  ] as const
  return (
    <section className="tracks pane">
      <div className="toolbar">
        <Icon title="撤销 ⌘/Ctrl Z" onClick={undo} disabled={!undo}>
          <Undo2 />
        </Icon>
        <Icon title="重做 ⌘/Ctrl ⇧ Z" onClick={redo} disabled={!redo}>
          <Redo2 />
        </Icon>
        <i />
        {controls.map(([kind, title, Symbol]) => (
          <Icon
            key={kind}
            title={title}
            disabled={!canEdit || (kind === 'cut' && !range && !selected && !op?.layer)}
            onClick={() => modify(kind)}
          >
            <Symbol />
          </Icon>
        ))}
        {detach && (
          <Icon
            title="分离音频"
            disabled={!detachable}
            onClick={() => {
              if (!detachable) return
              pauseEditing()
              detach(detachable)
            }}
          >
            <FileAudio2 />
          </Icon>
        )}
        {moveClip && (
          <>
            <i />
            <Icon
              title="所选片段前移一位"
              disabled={selectedIndex <= 0}
              onClick={() => shiftClip(selectedIndex - 1)}
            >
              <ArrowLeft />
            </Icon>
            <Icon
              title="所选片段后移一位"
              disabled={selectedIndex < 0 || selectedIndex >= t.clips.length - 1}
              onClick={() => shiftClip(selectedIndex + 2)}
            >
              <ArrowRight />
            </Icon>
          </>
        )}
        <i />
        <button type="button" className="fx-open" disabled={!canEdit} onClick={() => modify('effect')}>
          <Layers />
          效果
        </button>
        {range ? (
          <span className="selection">
            已选 {stamp(range[1] - range[0])}
            <Icon title="取消选区" onClick={() => mark()}>
              <X />
            </Icon>
          </span>
        ) : (
          <small>
            {readOnly
              ? compared
                ? '方案对比 · 只读'
                : '原片对比 · 只读'
              : selected
                ? '已选片段 · ' + stamp(selected.end - selected.start)
                : '拖动轨道选取范围'}
          </small>
        )}
        <div className="spacer" />
        <Icon
          title="自动吸附（按住 Alt 暂停）"
          className="snap-toggle"
          aria-pressed={snapping}
          onClick={() => setSnapping(!snapping)}
        >
          <Magnet />
        </Icon>
        <Icon title="适应时间线" onClick={() => setZoom(1)}>
          <Proportions />
        </Icon>
        <Icon title="缩小时间线" onClick={() => setZoom(Math.max(1, zoom / 1.5))}>
          <Minus />
        </Icon>
        <input
          type="range"
          min="1"
          max="18"
          step=".1"
          value={zoom}
          aria-label="时间线缩放"
          onChange={(e) => setZoom(Number(e.target.value))}
        />
        <Icon title="放大时间线" onClick={() => setZoom(Math.min(18, zoom * 1.5))}>
          <Plus />
        </Icon>
      </div>
      <div
        className={
          'lanes' +
          (showEffects ? ' has-effects' : '') +
          (hasLayers ? ' has-layers' : '') +
          (soundRows.length > 1 ? ' split-audio' : '')
        }
        style={{ '--effect-depth': effects.depth, '--audio-rows': soundRows.length } as CSSProperties}
      >
        <div className="track-names rows">
          <small>{compared ? '方案' : original ? '原片' : '时间线'}</small>
          <span>
            <Captions />
            字幕
          </span>
          {hasLayers ? (
            <div
              ref={effectLabels}
              className="layer-labels"
              onWheel={(e) => {
                if (effectsLane.current) effectsLane.current.scrollTop += e.deltaY
              }}
            >
              {Array.from({ length: effects.depth }, (_, row) => {
                const track = effects.tracks[row]
                return (
                  <span key={row}>
                    {track ? <Film /> : <Layers />}
                    {track ? '叠加 ' + track : '效果'}
                  </span>
                )
              })}
            </div>
          ) : (
            showEffects && (
              <span>
                <Layers />
                效果
              </span>
            )
          )}
          <span>
            <Film />
            视频
          </span>
          <span>
            <AudioLines />
            原声
          </span>
          {soundRows.map(({ label, Symbol }) => (
            <span key={label}>
              <Symbol />
              {label}
            </span>
          ))}
        </div>
        <div ref={scroll} className="scrubber" {...drop.zone}>
          <div
            className="rows content"
            ref={content}
            style={{ width: length * pps }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={cancelDrag}
            onLostPointerCapture={cancelDrag}
          >
            <div className="ruler" style={{ backgroundSize: (step * pps) / 5 + 'px 5px' }}>
              {Array.from({ length: Math.min(800, Math.ceil(length / step)) }, (_, i) => (
                <span style={{ left: i * step * pps }} key={i}>
                  {stamp(i * step, step < 1)}
                </span>
              ))}
            </div>
            <div className="lane caption-lane">
              {t.captions.map((c) => (
                <button
                  key={c.id}
                  data-operation
                  className={'cue' + (op?.id === c.id ? ' active' : '')}
                  style={position(c.start, c.end)}
                  title={c.text + ' · 双击编辑'}
                  onClick={() => focus(opById.get(c.id)!)}
                  onDoubleClick={() => focus(opById.get(c.id)!, true)}
                >
                  {c.text}
                </button>
              ))}
            </div>
            {showEffects && (
              <div
                ref={effectsLane}
                onScroll={syncLabels}
                className="lane effects-lane"
                role="group"
                aria-label="效果与补充画面"
              >
                {hasLayers && (
                  <LayerBlocks
                    layers={effects.layers}
                    tracks={effects.tracks}
                    assets={assetById}
                    active={op?.id}
                    lane={effectsLane}
                    scroll={scroll}
                    pps={pps}
                    duration={t.duration}
                    targets={targets}
                    snapping={snapping}
                    clock={clock}
                    guide={guide}
                    showGuide={showGuide}
                    focus={focus}
                    readOnly={readOnly}
                    moveLayer={readOnly ? undefined : moveLayer}
                  />
                )}
                {effects.cues.map(({ op: effect, start, end, row }) => {
                  const Symbol =
                    effect.kind === 'fade' ? Blend : effect.kind === 'motion' ? ZoomIn : Clapperboard
                  const name = effect.assetId && assetById.get(effect.assetId)?.name
                  const label = describe(effect) + (name ? ' · ' + name : '')
                  const title = label + ' · ' + stamp(start) + ' – ' + stamp(end)
                  const width = (end - start) * pps
                  const active = op?.id === effect.id
                  return (
                    <button
                      type="button"
                      key={effect.id + ':' + start}
                      data-operation
                      className={'cue effect-' + effect.kind + (active ? ' active' : '')}
                      style={{ ...position(start, end), top: 'calc(var(--effect-height) * ' + row + ')' }}
                      aria-label={title}
                      aria-pressed={active}
                      title={title + ' · 双击编辑'}
                      onClick={() => focus(effect)}
                      onDoubleClick={() => focus(effect, true)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          focus(effect, true)
                        }
                      }}
                    >
                      {width >= 18 && <Symbol />}
                      {width >= 52 && <span>{label}</span>}
                    </button>
                  )
                })}
              </div>
            )}
            <div className="lane video-lane">
              {t.clips.map((c, i) => {
                const a = assetById.get(c.assetId)!
                return (
                  <div
                    key={i}
                    data-clip={i}
                    className={'clip' + active(c)}
                    style={{
                      ...position(c.start, c.end),
                      backgroundImage: a.poster ? 'url(' + a.poster + ')' : '',
                    }}
                  >
                    {strips.has(a.id) && <Thumbnails strip={strips.get(a.id)!} asset={a} clip={c} />}
                    <span>
                      {c.speed !== 1 ? c.speed + '× · ' : ''}
                      {a.name}
                    </span>
                    {canMove && (c.end - c.start) * pps >= 48 && (
                      <div data-move title="拖到主轨切点调整顺序 · Esc 取消" {...drop.handle}>
                        <GripVertical />
                      </div>
                    )}
                    {canEdit &&
                      trimRange &&
                      c.end - c.start >= 2 * frame &&
                      (c.end - c.start) * pps >= 24 && (
                        <>
                          <div data-trim="start" title="向右拖动裁剪片头 · Esc 取消" />
                          <div data-trim="end" title="向左拖动裁剪片尾 · Esc 取消" />
                        </>
                      )}
                  </div>
                )
              })}
              <div ref={drop.preview} className="clip-drop" aria-hidden="true" hidden>
                <span />
              </div>
            </div>
            <div className="lane audio-lane">
              {t.clips.map((c, i) => {
                const a = assetById.get(c.assetId)!
                return (
                  <div key={i} data-clip={i} className={'wave' + active(c)} style={position(c.start, c.end)}>
                    <Wave clip={c} asset={a} peaks={peaks.get(a.id) ?? a.peaks} />
                  </div>
                )
              })}
              {batchId &&
                cuts.map(({ op: cut, ordinal, start, end }) =>
                  ordinal && end > start ? (
                    <span
                      key={cut.id}
                      aria-hidden="true"
                      className="silence-band"
                      data-status={cut.status}
                      style={position(start, end)}
                    />
                  ) : null,
                )}
            </div>
            {soundRows.map(({ label, Symbol, cues, detached }) => (
              <div
                key={label}
                className={'lane music-lane' + (detached ? ' detached' : '')}
                role="group"
                aria-label={label}
              >
                {cues.map((c) => {
                  const track = opById.get(c.id)!
                  const name = assetById.get(c.assetId)?.name
                  const speed = c.speed && c.speed !== 1 ? c.speed + '× · ' : ''
                  const title = label + ' · ' + speed + name + ' · ' + stamp(c.start) + ' – ' + stamp(c.end)
                  function choose(edit = false) {
                    focus(track, edit)
                    // A cut can leave several visible pieces of one recording.
                    if (detached && Math.abs(clock.time - c.start) > 1e-6) clock.seek(c.start)
                  }
                  return (
                    <button
                      key={c.id + ':' + (c.sourceStart ?? c.start)}
                      type="button"
                      data-operation
                      className={'cue' + (op?.id === c.id ? ' active' : '')}
                      style={position(c.start, c.end)}
                      aria-label={title}
                      aria-pressed={op?.id === c.id}
                      title={title + (compared ? '' : ' · 双击编辑')}
                      onClick={() => choose()}
                      onDoubleClick={() => choose(true)}
                      onKeyDown={(e) => {
                        if (e.key === ' ') e.stopPropagation()
                      }}
                    >
                      <Symbol />
                      {speed}
                      {name}
                    </button>
                  )
                })}
              </div>
            ))}
            {cuts.map(({ op: c, start, ordinal }) => {
              const current = op?.id === c.id
              const state = c.status === 'pending' ? '待剪去' : c.status === 'disabled' ? '已停用' : '已剪去'
              const label =
                (ordinal ? '第 ' + ordinal + ' 处静音 · ' : '') +
                state +
                ' ' +
                stamp(c.end - c.start) +
                ' · 原片 ' +
                stamp(c.start)
              const Symbol = c.status === 'pending' ? Clock3 : c.status === 'disabled' ? RotateCcw : Scissors
              return (
                <button
                  key={c.id}
                  type="button"
                  data-operation
                  data-status={c.status}
                  data-batch-id={c.batchId}
                  style={{ left: pps * start }}
                  aria-pressed={current || !!ordinal}
                  aria-label={label}
                  title={label + (compared ? '，点击查看' : '，点击查看或调整')}
                  className={
                    'cut-point' +
                    (current || ordinal ? ' chosen' : '') +
                    (ordinal ? ' batch-highlight' : '') +
                    (current ? ' current' : '')
                  }
                  onKeyDown={(e) => {
                    if (e.key === ' ') e.stopPropagation()
                  }}
                  onClick={() => focus(c, !compared)}
                >
                  <Symbol aria-hidden="true" />
                </button>
              )
            })}
            {range && <div className="range" style={position(...range)} />}
            <div ref={preview} className="trim-preview" hidden />
            <div ref={head} className="head" />
            <div ref={guide} className="snap-guide" hidden>
              <span />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
