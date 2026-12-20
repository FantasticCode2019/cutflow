import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { RotateCw } from 'lucide-react'
import { editFps } from '../core/editClock'
import { layerPose, layerSize, layerTracks, layerValues } from '../core/layers'
import { layerSources } from '../core/layerPlayback'
import { GifPreview } from './GifPreview'
import { PreviewFrames } from './previewFrames'
import type { Asset, Overlay, VideoLayer, Timeline } from '../core/types'
import type { Transport } from './common'
import './layerCanvas.css'

export type LayerControls = {
  activeLayer?: string
  pickLayer?: (id: string, edit?: boolean) => void
  transformLayer?: (id: string, layer: VideoLayer) => void
}
type Frame = { width: number; height: number }
type Shot = Overlay & { layer: VideoLayer; asset: Asset; mirror?: PreviewFrames }
type Options = LayerControls & {
  frame: Frame
  clock: Transport
  playing: boolean
  error: (message: string) => void
}
type Patch = Parameters<typeof layerPose>[2]
type Pose = ReturnType<typeof layerValues>
type Drag = {
  pointer: number
  handle?: string
  x: number
  y: number
  bounds: DOMRect
  time: number
  draft?: VideoLayer
}

const mediaTime = (shot: Shot, now: number) => now - shot.start + (shot.mediaOffset ?? 0)
const limit = (n: number, min = 0, max = 100) => Math.round(Math.max(min, Math.min(max, n)) * 100) / 100
const degrees = (n: number) => limit(((n + 540) % 360) - 180, -180, 180)

// Share transient gestures between the canvas and its inspector only. The
// project, playback pipeline and undo stack change once on pointer release.
type Listener = (id: string, layer?: VideoLayer) => void
const previews = new WeakMap<Transport, Set<Listener>>()
export function listenLayerDraft(clock: Transport, id: string, draw: (layer?: VideoLayer) => void) {
  const listeners = previews.get(clock) ?? new Set<Listener>()
  previews.set(clock, listeners)
  const listener: Listener = (target, layer) => {
    if (id === target) draw(layer)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function previewLayer(clock: Transport, id: string, layer?: VideoLayer) {
  previews.get(clock)?.forEach((draw) => draw(id, layer))
}

function dragPatch(layer: VideoLayer, drag: Drag, e: PointerEvent): Patch {
  const { x, y, scale, rotation } = layerValues(layer, drag.time)
  const { width, height, left, top } = drag.bounds
  const dx = e.clientX - drag.x,
    dy = e.clientY - drag.y
  if (!drag.handle) return { x: limit(x + (100 * dx) / width), y: limit(y + (100 * dy) / height) }
  const a = drag.x - (left + (x * width) / 100),
    b = drag.y - (top + (y * height) / 100)
  if (drag.handle === 'rotate') {
    const turn = ((Math.atan2(b + dy, a + dx) - Math.atan2(b, a)) * 180) / Math.PI
    const angle = rotation + turn
    return { rotation: degrees(e.shiftKey ? Math.round(angle / 15) * 15 : angle) }
  }
  return { scale: limit((scale * Math.hypot(a + dx, b + dy)) / Math.max(1, Math.hypot(a, b)), 5, 200) }
}

function keyPatch(layer: VideoLayer, time: number, e: KeyboardEvent, frame: Frame): Patch | undefined {
  const { x, y, scale, rotation, opacity } = layerValues(layer, time)
  const step = e.shiftKey ? 10 : 1
  switch (e.key) {
    case 'ArrowLeft':
      return { x: limit(x - (step * 100) / frame.width) }
    case 'ArrowRight':
      return { x: limit(x + (step * 100) / frame.width) }
    case 'ArrowUp':
      return { y: limit(y - (step * 100) / frame.height) }
    case 'ArrowDown':
      return { y: limit(y + (step * 100) / frame.height) }
    case '+':
    case '=':
      return { scale: limit(scale + step, 5, 200) }
    case '_':
    case '-':
      return { scale: limit(scale - step, 5, 200) }
    case '[':
    case '{':
      return { rotation: degrees(rotation - step) }
    case ']':
    case '}':
      return { rotation: degrees(rotation + step) }
    case ',':
    case '<':
      return { opacity: limit(opacity - step) }
    case '.':
    case '>':
      return { opacity: limit(opacity + step) }
  }
}

// The stage clips overflowing artwork. Move only the grips back into view,
// keeping the real selection outline and its rotation center unchanged.
function pinHandles(handles: HTMLElement, bounds: Frame, { x, y, rotation }: Pose, size: Frame) {
  const rad = (rotation * Math.PI) / 180
  const cos = Math.cos(rad),
    sin = Math.sin(rad)
  const inset = (n: number, edge: number) => Math.max(11, Math.min(edge - 11, n)) - n
  for (const grip of handles.querySelectorAll<HTMLElement>('[data-handle]')) {
    const key = grip.dataset.handle!
    const u = key === 'rotate' ? 0 : key.endsWith('w') ? -size.width / 2 : size.width / 2
    const v =
      key === 'rotate' ? -size.height / 2 - 21 : key.startsWith('n') ? -size.height / 2 : size.height / 2
    const dx = inset((x * bounds.width) / 100 + u * cos - v * sin, bounds.width)
    const dy = inset((y * bounds.height) / 100 + u * sin + v * cos, bounds.height)
    if (key !== 'rotate') {
      const direction = Math.round(((Math.atan2(v, u) + rad) * 4) / Math.PI)
      grip.style.cursor = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][(direction + 8) % 4]
    }
    grip.style.translate = dx || dy ? dx * cos + dy * sin + 'px ' + (dy * cos - dx * sin) + 'px' : ''
    grip.toggleAttribute('data-inset', !!(dx || dy))
  }
}

function SharedPicture({
  shot,
  frame,
  source,
  fallback,
}: {
  shot: Shot
  frame: Frame
  source: PreviewFrames
  fallback: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const scale = Math.max(shot.layer.scale, ...(shot.layer.keys ?? []).map((k) => k.scale ?? 0))
  const size = layerSize(shot.asset, frame, scale)
  const width = Math.min(size.width, shot.asset.width)
  const height = Math.min(size.height, shot.asset.height)
  useLayoutEffect(() => {
    const element = canvas.current!
    const context = element.getContext('2d', { alpha: false })
    if (!context) return fallback()
    element.addEventListener('contextlost', fallback)
    const stop = source.subscribe((video) => {
      if (video.src !== shot.asset.url) return
      try {
        context.drawImage(video, 0, 0, width, height)
      } catch {
        fallback()
      }
    })
    return () => {
      stop()
      element.removeEventListener('contextlost', fallback)
    }
  }, [source, shot, width, height, fallback])
  return <canvas ref={canvas} width={width} height={height} aria-hidden />
}

// A track owns at most one muted decoder. Synchronous tracks reuse a
// presented frame while keeping their own transform, gestures and opacity.
// Only shot boundaries update React state. Scrubs and keyframes follow the transport directly.
function Track({
  shots,
  output,
  rate,
  clock,
  playing,
  frame,
  activeLayer,
  pickLayer,
  transformLayer,
  error,
}: Options & { shots: Shot[]; output: PreviewFrames; rate: number }) {
  const [shot, show] = useState<Shot>()
  const [independent, setIndependent] = useState(false)
  const fallback = useCallback(() => setIndependent(true), [])
  const mirror = !independent && shot?.mirror
  const media = useRef<HTMLDivElement>(null)
  const handles = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const drag = useRef<Drag | undefined>(undefined)
  const editable = !!pickLayer && !!transformLayer
  const selected = editable && shot && activeLayer === shot.id && !playing

  function fail() {
    clock.pause()
    error('无法加载叠加画面，请检查素材或重新导入')
  }
  useLayoutEffect(() => {
    const el = video.current!
    output.setSource(el)
    let current: Shot | undefined | null = null
    let next = 0,
      closed = false
    const unsubscribe = clock.subscribe((now) => {
      // Compiled tracks are sorted and disjoint. Retain the cursor for ordinary playback.
      if (now >= (shots[next]?.end ?? Infinity) || now < (shots[next - 1]?.end ?? 0)) {
        let lo = 0,
          hi = shots.length
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (shots[mid].end <= now) lo = mid + 1
          else hi = mid
        }
        next = lo
      }
      const candidate = shots[next]
      const active = candidate?.start <= now ? candidate : undefined
      const changed = current !== active
      if (changed) {
        current = active
        show(active)
      }
      if (!independent && candidate?.mirror) {
        // Skipping between gaps can change the preloaded shot without changing active.
        if (el.hasAttribute('src')) {
          el.pause()
          el.removeAttribute('src')
          el.load()
        }
        return
      }
      if (!playing || !active || active.asset.imageUrl || active.asset.gif) {
        if (!el.paused) el.pause()
      }
      // Preseek the next video in gaps. Render original stills directly to preserve alpha.
      if (!candidate || candidate.asset.imageUrl || candidate.asset.gif) return
      const target = active ? mediaTime(active, now) : (candidate.mediaOffset ?? 0)
      const load = el.src !== candidate.asset.url
      if (load) el.src = candidate.asset.url
      const drift = Math.abs(el.currentTime - target)
      if (drift > 0.001 && (load || changed || !playing || (!el.seeking && drift > 0.07)))
        el.currentTime = target
      if (playing && active && el.paused && !el.ended && !el.error) {
        void el.play().catch((e) => {
          if (!closed && active === current && e.name !== 'AbortError') fail()
        })
      }
    })
    return () => {
      closed = true
      unsubscribe()
      output.setSource()
      el.pause()
    }
  }, [shots, clock, playing, output, independent])

  function draw(item: Shot, layer: VideoLayer, time: number) {
    const pose = layerValues(layer, time)
    const { x, y, rotation, opacity } = pose
    const size = layerSize(item.asset, frame, pose.scale)
    const sx = size.width / frame.width,
      sy = size.height / frame.height
    // Animate only compositor properties during playback. Handles stay a
    // constant size in screen pixels and only exist while paused.
    const picture = media.current!
    picture.style.transform = `translate(${x - 50}%, ${y - 50}%) rotate(${rotation}deg) scale(${sx}, ${sy})`
    picture.style.opacity = String(opacity / 100)
    const box = handles.current
    if (!box) return
    const bounds = drag.current?.bounds ?? box.parentElement!.getBoundingClientRect()
    pinHandles(box, bounds, pose, {
      width: bounds.width * sx,
      height: bounds.height * sy,
    })
    box.style.width = 100 * sx + '%'
    box.style.height = 100 * sy + '%'
    box.style.left = x + '%'
    box.style.top = y + '%'
    box.style.transform = 'translate(-50%, -50%) rotate(' + rotation + 'deg)'
  }

  useLayoutEffect(() => {
    drag.current = undefined
  }, [shot, editable])

  useLayoutEffect(() => {
    if (!shot) return
    let draft: VideoLayer | undefined
    const refresh = () => {
      if (!drag.current) draw(shot, draft ?? shot.layer, mediaTime(shot, clock.time))
    }
    const detach = selected
      ? listenLayerDraft(clock, shot.id, (layer) => {
          draft = layer
          refresh()
        })
      : undefined
    const observer = selected ? new ResizeObserver(refresh) : undefined
    observer?.observe(media.current!.parentElement!)
    draw(shot, shot.layer, mediaTime(shot, clock.time))
    const unsubscribe = shot.layer.keys && clock.subscribe(refresh)
    return () => {
      detach?.()
      observer?.disconnect()
      unsubscribe?.()
    }
  }, [shot, selected, clock, frame.width, frame.height])

  function finish(commit = false) {
    const gesture = drag.current
    if (!gesture || !shot) return
    previewLayer(clock, shot.id)
    drag.current = undefined
    draw(shot, shot.layer, mediaTime(shot, clock.time))
    if (commit && gesture.draft && gesture.time === mediaTime(shot, clock.time))
      transformLayer?.(shot.id, gesture.draft)
  }

  function pose(time: number, patch: Patch) {
    try {
      return layerPose(shot!.layer, time, patch, rate)
    } catch (e) {
      finish()
      error((e as Error).message)
    }
  }

  function down(e: PointerEvent<HTMLDivElement>) {
    if (!shot || !editable || e.button !== 0 || !e.isPrimary || drag.current) return
    e.preventDefault()
    clock.pause()
    media.current!.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = {
      pointer: e.pointerId,
      handle: (e.target as Element).closest<HTMLElement>('[data-handle]')?.dataset.handle,
      x: e.clientX,
      y: e.clientY,
      bounds: media.current!.parentElement!.getBoundingClientRect(),
      time: mediaTime(shot, clock.time),
    }
    pickLayer(shot.id)
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!shot || !d || e.pointerId !== d.pointer) return
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 2) {
      d.draft = undefined
      previewLayer(clock, shot.id)
      draw(shot, shot.layer, d.time)
      return
    }
    d.draft = pose(d.time, dragPatch(shot.layer, d, e))
    if (d.draft) {
      previewLayer(clock, shot.id, d.draft)
      draw(shot, d.draft, d.time)
    }
  }

  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (!shot || !editable || e.nativeEvent.isComposing) return
    if (drag.current) {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') finish()
      return
    }
    if (e.key === 'Escape') media.current?.blur()
    if (e.metaKey || e.ctrlKey || e.altKey || (playing && e.key !== 'Enter')) return
    const position = mediaTime(shot, clock.time)
    const patch = keyPatch(shot.layer, position, e, frame)
    if (!patch && e.key !== 'Enter') return
    e.preventDefault()
    e.stopPropagation()
    clock.pause()
    pickLayer(shot.id, !patch)
    if (patch) {
      const layer = pose(position, patch)
      if (layer) transformLayer(shot.id, layer)
    }
  }

  const interaction =
    editable && shot
      ? {
          onPointerDown: down,
          onPointerMove: move,
          onPointerUp: (e: PointerEvent) => {
            if (drag.current?.pointer === e.pointerId) finish(true)
          },
          onPointerCancel: () => finish(),
          onLostPointerCapture: () => finish(),
          onClick: (e: React.MouseEvent) => e.stopPropagation(),
          onDoubleClick: () => pickLayer(shot.id, true),
        }
      : undefined
  return (
    <>
      <div
        ref={media}
        className="preview-layer"
        data-track={shots[0].layer.track}
        data-layer-id={shot?.id}
        data-playing={playing || undefined}
        hidden={!shot}
        role={editable ? 'button' : undefined}
        tabIndex={editable ? 0 : undefined}
        aria-label={shot && '叠加 ' + shot.layer.track + ' · ' + shot.asset.name}
        title={
          editable ? '拖动移动 · 双击编辑 · 方向键微调 · + / − 缩放 · [ / ] 旋转 · , / . 不透明度' : undefined
        }
        onKeyDown={key}
        onBlur={() => finish()}
        {...interaction}
      >
        <video
          ref={video}
          playsInline
          preload="auto"
          muted
          hidden={!!shot?.asset.imageUrl || !!shot?.asset.gif || !!mirror}
          onError={fail}
        />
        {mirror && (
          <SharedPicture key={shot.id} source={mirror} shot={shot} frame={frame} fallback={fallback} />
        )}
        {shot?.asset.gif && <GifPreview key={shot.id} shot={shot} clock={clock} fail={fail} />}
        {shot?.asset.imageUrl && <img src={shot.asset.imageUrl} draggable={false} alt="" onError={fail} />}
      </div>
      {selected && (
        <div ref={handles} className="layer-handles" data-layer-id={shot.id} {...interaction}>
          {['nw', 'ne', 'se', 'sw'].map((corner) => (
            <span key={corner} data-handle={corner} title="拖动缩放" />
          ))}
          <span data-handle="rotate" title="拖动旋转 · 按住 Shift 每次旋转 15°">
            <RotateCw />
          </span>
        </div>
      )}
    </>
  )
}

export function LayerCanvas({
  timeline,
  mainFrames,
  assets,
  ...options
}: Options & { timeline: Timeline; mainFrames: PreviewFrames; assets: Asset[] }) {
  const { tracks, feeds } = useMemo(() => {
    const feeds = [mainFrames, ...layerTracks.map(() => new PreviewFrames())]
    const sources =
      window.cutflow.appleSilicon &&
      typeof HTMLVideoElement.prototype.requestVideoFrameCallback === 'function'
        ? layerSources(timeline)
        : undefined
    const media = new Map(assets.map((a) => [a.id, a]))
    const groups: Shot[][] = layerTracks.map(() => [])
    for (const o of timeline.overlays ?? []) {
      if (!o.layer) continue
      const asset = media.get(o.assetId)!
      const owner = asset.imageUrl || asset.gif ? undefined : sources?.get(o)
      const mirror = owner === undefined ? undefined : feeds[owner]
      groups[o.layer.track - 1].push({ ...o, layer: o.layer, asset, mirror })
    }
    return { tracks: groups, feeds }
  }, [timeline, mainFrames, assets])
  return tracks.map((shots, i) =>
    shots.length ? (
      <Track key={i} shots={shots} output={feeds[i + 1]} rate={editFps(timeline.fps)} {...options} />
    ) : null,
  )
}
