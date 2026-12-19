import { useLayoutEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Import,
  Maximize,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { clipAt } from '../core/timeline'
import { graphicKey } from '../core/graphics'
import { drawGraphics, graphicFrames } from './graphics'
import { frameSize } from '../core/bridge'
import type { Asset, Project, Timeline } from '../core/types'
import { Icon, stamp, Transport } from './common'
import { LayerCanvas, type LayerControls } from './LayerCanvas'
import './preview.css'

type Props = LayerControls & {
  project: Project
  timeline: Timeline
  clock: Transport
  compared?: string
  original: boolean
  proof: () => void
  toggle: () => void
  setRatio: (r: Project['ratio']) => void
  pick: () => void
  demo: () => void
  error: (message: string) => void
}

// Use the same rasterizer at preview and export time, independent of FFmpeg's font support.
function paint(canvas: HTMLCanvasElement, text: string, emphasis = false, frame = 9) {
  const ctx = canvas.getContext('2d')!,
    w = canvas.width,
    h = canvas.height
  ctx.clearRect(0, 0, w, h)
  if (!text) return
  ctx.save()
  if (emphasis) {
    // A short ease-out with restrained overshoot. Export uses the same samples.
    const amount = Math.max(0, 1 - frame / 9)
    const zoom = 1 + 0.64 * amount ** 2 - 0.9 * amount ** 3
    ctx.translate(w / 2, h / 2)
    ctx.scale(zoom, zoom)
    ctx.translate(-w / 2, -h / 2)
  }
  const size = Math.round(Math.min(w, h) * (emphasis ? 0.083 : 0.059))
  ctx.font = `600 ${size}px "PingFang SC","Microsoft YaHei",sans-serif`
  ctx.textAlign = 'center'
  ctx.lineJoin = 'round'
  ctx.lineWidth = size * 0.12
  ctx.strokeStyle = 'rgba(0,0,0,.8)'
  ctx.fillStyle = emphasis ? '#d0faa5' : 'white'
  const lines: string[] = []
  let line = ''
  for (const char of text) {
    if (char === '\n' || ctx.measureText(line + char).width > w * 0.88) {
      lines.push(line)
      line = ''
    }
    if (char !== '\n') line += char
  }
  lines.push(line)
  lines.forEach((value, i) => {
    const y = emphasis
      ? h / 2 + size * 0.34 + (i - (lines.length - 1) / 2) * size * 1.22
      : h * 0.895 - (lines.length - i - 1) * size * 1.35
    ctx.strokeText(value, w / 2, y)
    ctx.fillText(value, w / 2, y)
  })
  ctx.restore()
}
function encodePng(canvas: HTMLCanvasElement) {
  return new Promise<string>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('无法生成字幕画面'))
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.onerror = () => reject(reader.error ?? new Error('无法读取字幕画面'))
      reader.readAsDataURL(blob)
    }, 'image/png')
  })
}

export async function captionFrames(
  t: Timeline,
  size: { width: number; height: number },
  signal?: AbortSignal,
  range?: [number, number],
): Promise<Record<string, string>> {
  signal?.throwIfAborted()
  const graphics = await graphicFrames(t, size, encodePng, signal, range)
  if (!t.captions.length) return graphics
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  // Encode one distinct cue at a time to bound the number of full-size
  // canvases in memory and let the UI process cancel and repaint events.
  const byText = new Map<string, string>()
  const images: Record<string, string> = Object.create(null)
  for (const cue of t.captions) {
    if (range && (cue.end <= range[0] || cue.start >= range[1])) continue
    for (let frame = cue.emphasis ? 0 : 9; frame <= 9; frame++) {
      const key = (cue.emphasis ? 'emphasis' : 'plain') + frame + ':' + cue.text
      let png = byText.get(key)
      if (!png) {
        paint(canvas, cue.text, cue.emphasis, frame)
        png = await encodePng(canvas)
        byText.set(key, png)
        signal?.throwIfAborted()
      }
      images[frame === 9 ? cue.id : cue.id + '@' + frame] = png
    }
  }
  return Object.assign(images, graphics)
}
function player(
  t: Timeline,
  assets: Asset[],
  clock: Transport,
  screen: HTMLElement,
  indicator: HTMLElement,
  muted: boolean,
  playing: boolean,
  onPlaying: (v: boolean) => void,
  error: (v: string) => void,
) {
  const videos = [...screen.querySelectorAll<HTMLVideoElement>(':scope > video')]
  const overlay = screen.querySelector<HTMLVideoElement>('.preview-overlay')
  const fade = screen.querySelector<HTMLElement>('.preview-fade')
  const canvas = screen.querySelector('canvas')!
  const inserts = t.overlays?.filter((item) => !item.layer) ?? []
  const upcoming = inserts.toReversed().sort((a, b) => a.start - b.start)
  let shown: (typeof inserts)[number] | undefined
  const byId = new Map(assets.map((a) => [a.id, a]))
  const beds = t.music.filter((m) => !m.detached)
  const music = beds.map((m) => {
    const el = new Audio(byId.get(m.assetId)!.url)
    el.loop = true
    el.volume = m.volume
    return el
  })
  // A single recording can have hundreds of cuts. Share one non-looping
  // player across the non-overlapping sections instead of opening a file per cut.
  const takes = t.music.filter((m) => m.detached).sort((a, b) => a.start - b.start)
  const recording = takes.length ? new Audio() : undefined
  let take: (typeof takes)[number] | undefined
  let index = -1,
    front = videos[1].style.visibility === 'visible' ? 1 : 0,
    frame = 0,
    caption = '',
    running = false
  const current = () => videos[front]
  const stop = () => {
    running = false
    cancelAnimationFrame(frame)
    for (const video of videos) video.pause()
    if (shown && !overlay?.error) syncOverlay(clock.time, true)
    music.forEach((a) => a.pause())
    recording?.pause()
    onPlaying(false)
  }
  const fail = () => {
    stop()
    error('预览解码失败，请检查素材或重新导入')
  }
  const start = (element: HTMLMediaElement) => {
    void element.play().catch((e) => {
      if (e.name !== 'AbortError' && running) fail()
    })
  }
  // Inserts follow the output clock, even when the underlying clip changes
  // speed. A single muted decoder preloads the next insert while idle.
  function syncOverlay(time: number, force: boolean) {
    if (!overlay) return
    const active = inserts.findLast((item) => time >= item.start && time < item.end)
    if (!active) {
      if (shown || force) {
        overlay.pause()
        overlay.style.visibility = 'hidden'
        const next = upcoming.find((item) => item.start > time)
        if (next) load(overlay, next.assetId, next.mediaOffset ?? 0)
      }
      shown = undefined
      return
    }
    const position = time - active.start + (active.mediaOffset ?? 0)
    const drift = Math.abs(overlay.currentTime - position)
    if (force || active !== shown || (!overlay.seeking && overlay.readyState >= 2 && drift > 0.07)) {
      load(overlay, active.assetId, position)
    }
    if (active !== shown) overlay.style.visibility = 'visible'
    shown = active
    if (running && overlay.paused && !overlay.ended) start(overlay)
  }
  function syncRecording(time: number, force: boolean) {
    if (!recording) return
    const previous = take
    if (!take || time < take.start || time >= take.end) {
      let lo = 0,
        hi = takes.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (takes[mid].end <= time) lo = mid + 1
        else hi = mid
      }
      take = takes[lo]
    }
    if (!take || time < take.start || muted) {
      if (!recording.paused) recording.pause()
      if (take && !muted && take !== previous) {
        load(recording, take.assetId, take.mediaOffset ?? 0)
        recording.volume = take.volume
      }
      return
    }
    const position = time - take.start + (take.mediaOffset ?? 0)
    if (
      take !== previous ||
      force ||
      (!recording.seeking && Math.abs(recording.currentTime - position) > 0.08)
    ) {
      load(recording, take.assetId, position)
      recording.volume = take.volume
    }
    if (running && recording.paused && !recording.ended) start(recording)
  }
  function update(time: number, force = false) {
    clock.tick(time)
    indicator.textContent = stamp(time)
    const clip = t.clips[index]
    if (clip?.motion) {
      const range = clip.motionRange ?? clip
      const progress = (time - range.start) / (range.end - range.start)
      const zoom = clip.zoom * (1 + (clip.motion - 1) * progress)
      current().style.transform = `scale(${zoom})`
    }
    syncOverlay(time, force)
    if (fade && t.fades) {
      let light = 1
      for (const { start, end } of t.fades) {
        if (time >= start && time < end) light *= Math.abs(2 * time - start - end) / (end - start)
      }
      fade.style.opacity = String(1 - light)
    }
    const cue = t.captions.findLast((c) => time >= c.start && time < c.end)
    const n = cue?.emphasis
      ? Math.min(9, Math.max(0, Math.floor(time * 30 + 1e-7) - Math.ceil(cue.start * 30 - 1e-7)))
      : 9
    const key = (cue ? cue.id + '@' + n : '') + graphicKey(t, time)
    if (key !== caption) {
      paint(canvas, cue?.text ?? '', cue?.emphasis, n)
      drawGraphics(canvas, t, time)
      caption = key
    }
    syncRecording(time, force)
    beds.forEach((m, i) => {
      const el = music[i]
      if (time >= m.start && time < m.end && running && !muted) {
        const position = (time - m.start + (m.mediaOffset ?? 0)) % byId.get(m.assetId)!.duration
        if (force || Math.abs(el.currentTime - position) > 0.12) el.currentTime = position
        if (el.paused) start(el)
      } else if (!el.paused) el.pause()
    })
  }
  function load(v: HTMLMediaElement, assetId: string, position: number) {
    const url = byId.get(assetId)!.url
    if (v.src !== url) v.src = url
    if (Math.abs(v.currentTime - position) > 0.001) v.currentTime = position
  }
  // Prepare the next discontinuous source in the spare decoder. Continuous
  // boundaries (volume, speed, split) stay on the same media clock.
  function show(n: number, time: number, advance = false) {
    const c = t.clips[n]
    if (!c) return
    const prev = t.clips[index]
    const continuous = advance && prev?.assetId === c.assetId && Math.abs(prev.out - c.in) < 0.0001
    if (!continuous) {
      const other = 1 - front
      if (
        videos[other].src === byId.get(c.assetId)!.url &&
        (advance || current().src !== videos[other].src)
      ) {
        current().pause()
        front = other
      }
      load(current(), c.assetId, c.in + (time - c.start) * c.speed)
    }
    const v = current()
    videos[1 - front].style.visibility = 'hidden'
    v.style.visibility = 'visible'
    v.style.transform = 'scale(' + c.zoom + ')'
    v.playbackRate = c.speed
    v.volume = c.volume
    v.muted = muted
    if (running && v.paused) start(v)
    if (index !== n) {
      index = n
      const next = t.clips[n + 1]
      if (next && (next.assetId !== c.assetId || Math.abs(c.out - next.in) > 0.0001))
        load(videos[1 - front], next.assetId, next.in)
    }
    update(time, true)
  }
  const seek = (time: number) => {
    const ts = Math.max(0, Math.min(time, t.duration))
    const n = clipAt(t, ts)
    show(n < 0 ? t.clips.length - 1 : n, ts)
  }
  function loop() {
    if (!running) return
    const v = current(),
      c = t.clips[index]
    if (!v.seeking && t.transitions?.length) {
      const now = v.ended ? c.end : Math.min(c.end, c.start + Math.max(0, v.currentTime - c.in) / c.speed)
      const target = clipAt(t, now)
      if (target > index) {
        show(target, now, false)
        frame = requestAnimationFrame(loop)
        return
      }
    }
    if (!v.seeking && (v.ended || v.currentTime >= c.out - 0.002)) {
      if (index + 1 === t.clips.length) {
        stop()
        update(t.duration)
        return
      }
      show(index + 1, c.end, true)
    } else if (!v.seeking) update(Math.min(c.end, c.start + Math.max(0, v.currentTime - c.in) / c.speed))
    frame = requestAnimationFrame(loop)
  }
  clock.seek = seek
  clock.pause = stop
  clock.play = () => {
    if (running) {
      stop()
      return
    }
    if (!t.duration) return
    if (clock.time >= t.duration - 0.001) seek(0)
    running = true
    onPlaying(true)
    start(current())
    syncOverlay(clock.time, true)
    frame = requestAnimationFrame(loop)
  }
  for (const v of videos) v.onerror = fail
  paint(canvas, '')
  if (t.duration) {
    seek(clock.time)
    if (playing) clock.play()
  } else {
    stop()
    update(0)
    for (const video of videos) {
      video.style.visibility = 'hidden'
      video.removeAttribute('src')
      video.load()
    }
  }
  return () => {
    running = false
    cancelAnimationFrame(frame)
    for (const v of videos) {
      v.onerror = null
      v.pause()
    }
    for (const a of recording ? [...music, recording] : music) {
      a.pause()
      a.removeAttribute('src')
      a.load()
    }
  }
}

export function Preview({
  timeline: t,
  project: p,
  clock,
  original,
  compared,
  toggle,
  proof,
  setRatio,
  pick,
  demo,
  error,
  activeLayer,
  pickLayer,
  transformLayer,
}: Props) {
  const container = useRef<HTMLDivElement>(null),
    screen = useRef<HTMLDivElement>(null),
    time = useRef<HTMLSpanElement>(null)
  const [muted, setMuted] = useState(false),
    [playing, setPlaying] = useState(false)
  const size = frameSize(p, 720)
  useLayoutEffect(() => {
    const layer = screen.current!
    return player(t, p.assets, clock, layer, time.current!, muted, playing, setPlaying, error)
  }, [t, muted, size.width, size.height])
  const step = (d: number) => {
    clock.pause()
    clock.seek(clock.time + d / 30)
  }
  return (
    <section className="preview pane" ref={container}>
      <div className="preview-title">
        {!original && t.duration > 0 ? (
          <button
            className="fx-preview"
            title="快速播放用于定位和检查图文。点击合成预览查看所有效果与混音"
            onClick={proof}
          >
            合成预览
          </button>
        ) : (
          <span>预览</span>
        )}
        {compared ? (
          <button className="return-to-edit" title="返回当前剪辑" onClick={toggle}>
            对比 · {compared} ×
          </button>
        ) : (
          <div className="seg">
            <button className={!original ? 'on' : ''} disabled={!original} onClick={toggle}>
              成片
            </button>
            <button
              className={original ? 'on' : ''}
              disabled={original || !t.sourceDuration}
              onClick={toggle}
            >
              原片
            </button>
          </div>
        )}
        <select
          aria-label="画面比例"
          value={p.ratio}
          disabled={original}
          onChange={(e) => setRatio(e.target.value as Project['ratio'])}
        >
          <option>16:9</option>
          <option>9:16</option>
          <option>1:1</option>
          <option value="original">原比例</option>
        </select>
      </div>
      <div className="screen-box">
        <div
          className="screen"
          ref={screen}
          style={{
            width: `min(100cqw, ${(100 * size.width) / size.height}cqh)`,
            aspectRatio: size.width / size.height,
            display: t.duration ? '' : 'none',
          }}
          onClick={() => clock.play()}
        >
          <video playsInline preload="auto" />
          <video playsInline preload="auto" />
          {t.overlays?.some((item) => !item.layer) && (
            <video className="preview-overlay" playsInline preload="auto" muted />
          )}
          {!!t.overlays?.length && (
            <LayerCanvas
              overlays={t.overlays}
              assets={p.assets}
              frame={size}
              clock={clock}
              playing={playing}
              activeLayer={activeLayer}
              pickLayer={original || compared ? undefined : pickLayer}
              transformLayer={original || compared ? undefined : transformLayer}
              error={error}
            />
          )}
          {!!t.fades?.length && <div className="preview-fade" aria-hidden />}
          <canvas width={size.width} height={size.height} />
        </div>
        {!t.duration && (
          <div className="empty">
            <span className="empty-mark">
              <Film />
            </span>
            <h2>{t.sourceDuration ? '所有片段都已移除' : '拖入视频，开始剪辑'}</h2>
            <p>
              {t.sourceDuration
                ? '在指令列表中停用删除操作来恢复画面'
                : '支持视频、音频及 PNG、JPEG、WebP 静态图片'}
            </p>
            <button className="primary" onClick={pick}>
              <Import />
              导入素材
            </button>
            {!p.assets.length && (
              <button className="subtle" onClick={demo}>
                试用示例工程 <ChevronRight />
              </button>
            )}
          </div>
        )}
      </div>
      <div className="controls">
        <div className="times">
          <span ref={time}>00:00.00</span>
          <em>/</em>
          {stamp(t.duration)}
        </div>
        <div>
          <Icon title="上一帧 ←" onClick={() => step(-1)}>
            <ChevronLeft />
          </Icon>
          <Icon
            className="play"
            title={playing ? '暂停 Space' : '播放 Space'}
            disabled={!t.duration}
            onClick={() => clock.play()}
          >
            {playing ? <Pause /> : <Play />}
          </Icon>
          <Icon title="下一帧 →" onClick={() => step(1)}>
            <ChevronRight />
          </Icon>
        </div>
        <div>
          <Icon title={muted ? '取消预览静音' : '预览静音'} onClick={() => setMuted(!muted)}>
            {muted ? <VolumeX /> : <Volume2 />}
          </Icon>
          <Icon
            title="全屏预览"
            onClick={() =>
              document.fullscreenElement ? document.exitFullscreen() : container.current?.requestFullscreen()
            }
          >
            <Maximize />
          </Icon>
        </div>
      </div>
    </section>
  )
}
