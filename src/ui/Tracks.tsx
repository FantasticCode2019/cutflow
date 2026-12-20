import { stickerZone, type PlaceSticker } from './stickerPlacement'
import { BeatMarkers } from './BeatMarkers'
import { Wave, Thumbnails } from './TrackMedia'
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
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
  ClipboardPaste,
  Copy,
  CopyPlus,
  Paintbrush,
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
import { describe, Icon, Modal, stamp, Transport } from './common'
import { cutMarkers } from '../core/silenceMarkers'
import { nearestSnap, snapPoints } from '../core/snapping'
import { editFps, frameTime } from '../core/editClock'
import { edgeTrim, type TrimEdge } from '../core/edgeTrim'
import { toggleSelection, emptySelection } from '../core/groupEditing'
import { layerTrack, type TrackId } from '../core/trackLocks'
import { TimelineTools, TrackLock, type TrackControls } from './TimelineTools'
import { checkDetach } from '../core/detach'
import { audioLanes } from '../core/recordingPlayback'
import { useTrackDrop } from './useTrackDrop'
import type { useTimelineClipboard } from './useTimelineClipboard'
import { LayerBlocks, type LayerCue } from './LayerBlocks'
import './effects.css'
import './trackEditing.css'
import './silenceMarkers.css'

export type Range = [number, number]
type Props = TrackControls & {
  clipboard: ReturnType<typeof useTimelineClipboard>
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
  proofBands?: import('../core/nearby').ReadyBand[]
  placeSticker?: PlaceSticker
  insertClip?: (assetId: string, before: number) => void
  detach?: (clip: Clip) => void
  moveLayer?: (op: Operation, start: number, track: number) => void
  focus: (o: Operation, edit?: boolean, at?: number) => void
  modify: (kind: Operation['kind']) => void
  undo?: () => void
  redo?: () => void
  peaks: Map<string, number[]>
  strips: Map<string, string>
  pause: () => void
}

type Effect = { op: Operation; start: number; end: number; row: number }
type Trim = { clip: Clip; edge: TrimEdge; initialTime: number; roll: boolean; index: number }

function ClipboardTools({ clipboard, clock }: Pick<Props, 'clipboard' | 'clock'>) {
  const paste = useSyncExternalStore(clock.subscribe, () => clipboard.conflict('paste'))
  const buttons = [
    ['copy', '复制所选 ⌘/Ctrl C', Copy],
    ['paste', '粘贴到播放头 ⌘/Ctrl V', ClipboardPaste],
    ['duplicate', '创建副本 ⌘/Ctrl D', CopyPlus],
    ['attributes', '粘贴属性 ⌘/Ctrl ⇧ V', Paintbrush],
  ] as const
  return buttons.map(([action, label, Symbol]) => {
    const reason = action === 'paste' ? paste : clipboard.conflict(action)
    return (
      <Icon
        key={action}
        title={reason ? label + ' · ' + reason : label}
        aria-label={label}
        disabled={!!reason}
        onClick={() => clipboard.run(action)}
      >
        <Symbol />
      </Icon>
    )
  })
}

function AttributePicker({ clipboard }: Pick<Props, 'clipboard'>) {
  const choices = clipboard.choices!
  const [picked, setPicked] = useState(() =>
    choices.filter((option) => !option.reason).map((option) => option.group),
  )
  const labels = {
    sound: ['声音', '原声音量、人声增强、均衡、降噪和压缩'],
    motion: ['运镜', '画面缩放和渐进推镜'],
    color: ['调色', '基础调色、专业调色和 LUT'],
  }
  return (
    <Modal title="粘贴属性" close={clipboard.close}>
      <form
        className="paste-attributes"
        onKeyDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          if (!picked.length) return
          clipboard.close()
          clipboard.run('attributes', picked)
        }}
      >
        <p>将所选属性应用到目标片段。相同类型的效果会被替换，片段时长和速度保持不变。</p>
        {choices.map(({ group, reason }) => (
          <label key={group}>
            <input
              type="checkbox"
              aria-label={labels[group][0]}
              disabled={!!reason}
              checked={picked.includes(group)}
              onChange={(e) =>
                setPicked(e.target.checked ? [...picked, group] : picked.filter((key) => key !== group))
              }
            />
            {labels[group][0]}
            <small>{reason ?? labels[group][1]}</small>
          </label>
        ))}
        <footer>
          <button type="button" className="secondary" onClick={clipboard.close}>
            取消
          </button>
          <button type="submit" className="primary" disabled={!picked.length}>
            粘贴所选属性
          </button>
        </footer>
      </form>
    </Modal>
  )
}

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

export function Tracks({
  clipboard,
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
  locks,
  toggleLock,
  group,
  chooseGroup,
  moveGroup,
  editEdge,
  notify,
  moveClip,
  insertClip,
  placeSticker,
  proofBands,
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
  const frame = 1 / editFps(t.fps)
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
  const mainLocked = locks.has('video') || locks.has('sound')
  const canMove = canEdit && !mainLocked && !!moveClip && t.clips.length > 1
  const pickedClips = useMemo(() => new Set(group?.clips), [group])
  const pickedCues = useMemo(() => new Set(group?.ids), [group])
  const lock = (id: TrackId) => (readOnly ? null : <TrackLock {...{ locks, toggleLock, id }} />)
  const multi = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) =>
    canEdit && (!!group || e.shiftKey || e.metaKey || e.ctrlKey)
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
  function initialGroup() {
    if (selectedIndex >= 0) return toggleSelection(emptySelection, selectedIndex)
    if (op && op.status === 'applied' && ['caption', 'music', 'overlay', 'fade', 'effect'].includes(op.kind))
      return toggleSelection(emptySelection, op.id)
    return emptySelection
  }
  function pick(item: string | number) {
    pauseEditing()
    chooseGroup(toggleSelection(group ?? initialGroup(), item))
  }
  function handleCue(
    e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; detail: number },
    item: Operation,
    otherwise: () => void,
  ) {
    if (!multi(e)) return otherwise()
    if (e.detail <= 1) pick(item.id)
  }
  const first = group?.clips[0] ?? selectedIndex,
    last = group?.clips.at(-1) ?? selectedIndex
  function shiftClip(before: number) {
    pauseEditing()
    if (group) moveGroup(group, { before })
    else moveClip?.(selectedIndex, before)
  }
  const drop = useTrackDrop({
    timeline: t,
    assets: assetById,
    group: group?.clips,
    scroll,
    pps,
    pause: pauseEditing,
    grab: (index) => {
      if (group) return
      select(t.clips[index])
      mark()
    },
    moveClip: canMove
      ? (index, before) => {
          if (!group) return moveClip?.(index, before)
          moveGroup(group, { before })
        }
      : undefined,
    insertClip: readOnly || mainLocked || group ? undefined : insertClip,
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
      return frameTime(t, raw)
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
    if (!seek && multi(e) && (!edge || group)) {
      if (clip) pick(Number(clip.dataset.clip))
      else chooseGroup()
      return
    }
    pauseEditing()
    e.currentTarget.setPointerCapture(e.pointerId)
    const pointer = { pointer: e.pointerId, x: e.clientX, latestX: e.clientX, alt: e.altKey }
    if (!seek && trimRange && current && (edge === 'start' || edge === 'end')) {
      const start = current[edge]
      const mode = {
        clip: current,
        edge,
        initialTime: clock.time,
        roll: e.shiftKey,
        index: Number(clip!.dataset.clip),
      } satisfies Trim
      drag.current = { ...pointer, start, mode }
      showGuide(start, mode.roll ? '联动相邻切点' : '向内裁剪 · 向外恢复', true)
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
  function edgeDelta(mode: Trim, dx: number, time: number) {
    if (Math.abs(dx) < 4) return 0
    const exact = time - mode.clip[mode.edge]
    // An outward drag at the first/last frame can cross the ruler edge.
    const raw =
      (mode.edge === 'start' && time === 0 && mode.clip.start === 0) ||
      (mode.edge === 'end' && time === t.duration && mode.clip.end === t.duration)
    const amount = raw ? dx / pps : exact
    return dx * amount > 0 ? Math.round(amount / frame) * frame : 0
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
        const el = preview.current!
        const delta = edgeDelta(d.mode, x - d.x, time)
        if (d.mode.roll || (d.mode.edge === 'start' ? delta < 0 : delta > 0)) {
          el.hidden = true
          return showGuide(
            time,
            (d.mode.roll ? '联动切点 ' : '向外恢复 ') + Math.round(Math.abs(delta) / frame) + ' 帧',
          )
        }
        const result = edgeTrim(t, d.mode.clip, d.mode.edge, time, x - d.x)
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
      const delta = edgeDelta(d.mode, e.clientX - d.x, time)
      if (d.mode.roll || (d.mode.edge === 'start' ? delta < 0 : delta > 0)) {
        if (!delta || readOnly) return cancelDrag()
        const { index, edge, roll, initialTime } = d.mode
        finishDrag()
        clock.seek(initialTime)
        editEdge({ index, edge, roll, delta })
        return
      }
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
  const active = (c: Clip, i: number) =>
    pickedClips.has(i) || c === selected || (op && c.opIds.includes(op.id)) ? ' active' : ''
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
      {clipboard.choices && <AttributePicker clipboard={clipboard} />}
      <div className="toolbar">
        <Icon title="撤销 ⌘/Ctrl Z" onClick={undo} disabled={!undo}>
          <Undo2 />
        </Icon>
        <Icon title="重做 ⌘/Ctrl ⇧ Z" onClick={redo} disabled={!redo}>
          <Redo2 />
        </Icon>
        <i />
        <ClipboardTools clipboard={clipboard} clock={clock} />
        <i />
        {controls.map(([kind, title, Symbol]) => (
          <Icon
            key={kind}
            title={title}
            disabled={!canEdit || !!group || (kind === 'cut' && !range && !selected && !op?.layer)}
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
              disabled={mainLocked || first <= 0}
              onClick={() => shiftClip(first - 1)}
            >
              <ArrowLeft />
            </Icon>
            <Icon
              title="所选片段后移一位"
              disabled={mainLocked || last < 0 || last >= t.clips.length - 1}
              onClick={() => shiftClip(last + 2)}
            >
              <ArrowRight />
            </Icon>
          </>
        )}
        <i />
        <button
          type="button"
          className="fx-open"
          disabled={!canEdit || !!group}
          onClick={() => modify('effect')}
        >
          <Layers />
          效果
        </button>
        <TimelineTools
          {...{ locks, toggleLock, group, moveGroup, editEdge, canEdit }}
          pause={pauseEditing}
          timeline={t}
          index={selectedIndex}
          toggleGroup={() => {
            pauseEditing()
            chooseGroup(group ? undefined : initialGroup())
          }}
        />
        {group ? (
          <small>
            {group.clips.length ? '拖动所选片段的手柄，或点「移动所选」' : '点选轨道内容，Esc 退出'}
          </small>
        ) : range ? (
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
            字幕{lock('caption')}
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
                    {lock(track ? layerTrack(track) : 'effect')}
                  </span>
                )
              })}
            </div>
          ) : (
            showEffects && (
              <span>
                <Layers />
                效果{lock('effect')}
              </span>
            )
          )}
          <span>
            <Film />
            视频{lock('video')}
          </span>
          <span>
            <AudioLines />
            原声{lock('sound')}
          </span>
          {soundRows.map(({ label, Symbol, detached }) => (
            <span key={label}>
              <Symbol />
              {label}
              {lock(detached ? 'recording' : 'music')}
            </span>
          ))}
        </div>
        <div ref={scroll} className="scrubber" {...drop.zone}>
          <div
            className="rows content"
            {...stickerZone(readOnly ? undefined : placeSticker, pps)}
            ref={content}
            style={{ width: length * pps }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={cancelDrag}
            onLostPointerCapture={cancelDrag}
          >
            <div className="ruler" style={{ backgroundSize: (step * pps) / 5 + 'px 5px' }}>
              {proofBands?.map(({ range: [start, end] }) => (
                <i
                  className="proof-band"
                  key={start}
                  aria-label={'已合成 ' + stamp(start) + ' 至 ' + stamp(end)}
                  style={position(start, end)}
                />
              ))}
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
                  className={'cue' + (pickedCues.has(c.id) || op?.id === c.id ? ' active' : '')}
                  style={position(c.start, c.end)}
                  title={c.text + ' · 双击编辑'}
                  onClick={(e) => handleCue(e, opById.get(c.id)!, () => focus(opById.get(c.id)!))}
                  onDoubleClick={(e) => {
                    if (!multi(e)) focus(opById.get(c.id)!, true)
                  }}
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
                    picked={pickedCues}
                    onPick={handleCue}
                    lane={effectsLane}
                    scroll={scroll}
                    pps={pps}
                    duration={t.duration}
                    targets={targets}
                    fps={t.fps}
                    snapping={snapping}
                    clock={clock}
                    guide={guide}
                    showGuide={showGuide}
                    focus={focus}
                    readOnly={readOnly || !!group}
                    moveLayer={
                      readOnly
                        ? undefined
                        : !group
                          ? moveLayer
                          : (item, start, track) => {
                              if (
                                !pickedCues.has(item.id) ||
                                group.clips.length ||
                                item.layer?.track !== track
                              )
                                return notify('请选择同组叠加片段水平移动，含主轨时请拖动主轨手柄')
                              const cue = effects.layers.find((c) => c.op === item)!
                              moveGroup(group, { seconds: start - cue.start })
                            }
                    }
                  />
                )}
                {effects.cues.map(({ op: effect, start, end, row }) => {
                  const Symbol =
                    effect.kind === 'fade' ? Blend : effect.kind === 'motion' ? ZoomIn : Clapperboard
                  const name = effect.assetId && assetById.get(effect.assetId)?.name
                  const label = describe(effect) + (name ? ' · ' + name : '')
                  const title = label + ' · ' + stamp(start) + ' – ' + stamp(end)
                  const width = (end - start) * pps
                  const active = pickedCues.has(effect.id) || op?.id === effect.id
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
                      onClick={(e) => handleCue(e, effect, () => focus(effect))}
                      onDoubleClick={(e) => {
                        if (!multi(e)) focus(effect, true, start)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !group) {
                          e.preventDefault()
                          focus(effect, true, start)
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
                    className={'clip' + active(c, i) + (a.offline ? ' offline-clip' : '')}
                    style={{
                      ...position(c.start, c.end),
                      backgroundImage:
                        a.poster && (c.end - c.start) * pps >= 5 ? 'url(' + a.poster + ')' : '',
                    }}
                  >
                    {(c.end - c.start) * pps >= 10 && strips.has(a.id) && (
                      <Thumbnails strip={strips.get(a.id)!} asset={a} clip={c} />
                    )}
                    <span>
                      {a.offline && '离线 · '}
                      {c.speed !== 1 ? c.speed + '× · ' : ''}
                      {a.name}
                    </span>
                    {canMove && (!group || pickedClips.has(i)) && (c.end - c.start) * pps >= 48 && (
                      <div data-move title="拖到主轨切点调整顺序 · Esc 取消" {...drop.handle}>
                        <GripVertical />
                      </div>
                    )}
                    {canEdit &&
                      !mainLocked &&
                      !group &&
                      trimRange &&
                      c.end - c.start >= 2 * frame &&
                      (c.end - c.start) * pps >= 24 && (
                        <>
                          <div data-trim="start" title="片头 · 向内裁剪，向外恢复，Shift 联动切点" />
                          <div data-trim="end" title="片尾 · 向内裁剪，向外恢复，Shift 联动切点" />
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
                  <div
                    key={i}
                    data-clip={i}
                    className={'wave' + active(c, i)}
                    style={position(c.start, c.end)}
                  >
                    <Wave
                      clip={c}
                      asset={a}
                      peaks={peaks.get(a.id) ?? a.peaks}
                      width={(c.end - c.start) * pps}
                    />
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
                      className={'cue' + (pickedCues.has(c.id) || op?.id === c.id ? ' active' : '')}
                      style={position(c.start, c.end)}
                      aria-label={title}
                      aria-pressed={pickedCues.has(c.id) || op?.id === c.id}
                      title={title + (compared ? '' : ' · 双击编辑')}
                      onClick={(e) => handleCue(e, track, () => choose())}
                      onDoubleClick={(e) => {
                        if (!multi(e)) choose(true)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === ' ') e.stopPropagation()
                      }}
                    >
                      <Symbol />
                      {speed}
                      {name}
                      {!detached && <BeatMarkers asset={assetById.get(c.assetId)!} cue={c} />}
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
