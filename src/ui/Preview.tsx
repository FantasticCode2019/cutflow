import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Palette,
  Crop,
  ScanFace,
  ChevronLeft,
  ChevronRight,
  Film,
  Import,
  Link2Off,
  Maximize,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { stickerZone, type PlaceSticker } from './stickerPlacement'
import { reframeAt, reframeRect } from '../core/reframe'
import { clipAt } from '../core/timeline'
import {
  clipPlaybackGain,
  lanePlaybackGain,
  musicPlayback,
  musicPosition,
  nextAudio,
  recordingPlayback,
} from '../core/recordingPlayback'
import { playbackIndex } from '../core/playbackIndex'
import { paint, paintCaptions } from './captionPaint'
import { graphicKey } from '../core/graphics'
import { drawGraphics, graphicFrames } from './graphics'
import { stepFrame, projectRates, editFps } from '../core/editClock'
import { NearbyProof } from './NearbyProof'
import type { ReadyBand } from '../core/nearby'
import { frameSize } from '../core/frameSize'
import type { Asset, Project, Timeline } from '../core/types'
import { Icon, stamp, Transport } from './common'
import { LayerCanvas, type LayerControls } from './LayerCanvas'
import { TrackingPreview } from './TrackingPreview'
import { PreviewFrames } from './previewFrames'
import { usePlaybackQuality } from './usePlaybackQuality'
import type { PlaybackMode } from '../core/playbackQuality'
import './preview.css'

type Props = LayerControls & {
  placeSticker?: PlaceSticker
  project: Project
  timeline: Timeline
  clock: Transport
  compared?: string
  original: boolean
  proof: (nearby?: boolean) => void
  onBands: (bands: ReadyBand[]) => void
  busy: boolean
  toggle: () => void
  setRate: (rate: number) => void
  grade: () => void
  reframe: () => void
  track: () => void
  setRatio: (r: Project['ratio']) => void
  pick: () => void
  demo: () => void
  error: (message: string) => void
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
  const images = await paintCaptions(t.captions, canvas, encodePng, signal, range)
  return Object.assign(images, graphics)
}
function player(
  t: Timeline,
  assets: Asset[],
  clock: Transport,
  screen: HTMLElement,
  mainFrames: PreviewFrames,
  indicator: HTMLElement,
  portrait: boolean,
  muted: boolean,
  playing: boolean,
  onPlaying: (v: boolean) => void,
  error: (v: string) => void,
) {
  const videos = [...screen.querySelectorAll<HTMLVideoElement>(':scope > video')]
  const placeholder = screen.querySelector<HTMLElement>('.preview-offline')!
  const overlay = screen.querySelector<HTMLVideoElement>('.preview-overlay')
  const fade = screen.querySelector<HTMLElement>('.preview-fade')
  const canvas = screen.querySelector<HTMLCanvasElement>(':scope > canvas')!
  const rate = editFps(t.fps)
  const inserts = t.overlays?.filter((item) => !item.layer) ?? []
  const insertAt = playbackIndex(inserts)
  const captionAt = playbackIndex(t.captions)
  let shown: (typeof inserts)[number] | undefined
  const byId = new Map(assets.map((a) => [a.id, a]))
  // A transition can synthesize an extra original-sound lane. Only online
  // recordings can supply that lane, even when a missing shot had audio.
  const { separate, lanes } = recordingPlayback(
    t,
    new Map(assets.filter((a) => !a.offline).map((a) => [a.id, a])),
  )
  const channel = (takes: Timeline['music'], loop: boolean) => {
    const el = new Audio()
    el.loop = loop
    return { takes, el, loop, index: -1 }
  }
  const audio = muted
    ? []
    : [
        ...musicPlayback(t).map((takes) => channel(takes, true)),
        ...lanes.map((takes) => channel(takes, false)),
      ]
  let index = -1,
    front = videos[1].style.visibility === 'visible' ? 1 : 0,
    frame = 0,
    caption = '',
    running = false
  const current = () => videos[front]
  let offlineSince: number | undefined
  const stop = () => {
    running = false
    cancelAnimationFrame(frame)
    for (const video of videos) video.pause()
    if (shown && !overlay?.error) syncOverlay(clock.time, true)
    for (const { el } of audio) el.pause()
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
    const active = inserts[insertAt(time)]
    if (!active) {
      if (shown || force) {
        overlay.pause()
        overlay.style.visibility = 'hidden'
        const next = inserts[insertAt(time, true)]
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
  function syncAudio(time: number, force: boolean) {
    const clip = t.clips[index]
    if (t.mixer && clip && offlineSince === undefined) {
      const video = current()
      const gain = clipPlaybackGain(t, clip, time)
      if (video.volume !== gain) video.volume = gain
    }
    for (const lane of audio) {
      const { el, takes, loop } = lane
      const index = nextAudio(takes, time)
      const take = takes[index]
      const changed = index !== lane.index
      lane.index = index
      if (!take || time < take.start) {
        if (!el.paused) el.pause()
        if (take && (changed || force)) load(el, take.assetId, take.mediaOffset ?? 0)
        continue
      }
      const speed = take.speed ?? 1
      const position = loop
        ? musicPosition(take, time, byId.get(take.assetId)!.duration)
        : (time - take.start) * speed + (take.mediaOffset ?? 0)
      const drift = Math.abs(el.currentTime - position)
      if (changed || force || (!el.seeking && drift > (loop ? 0.12 : 0.08 * speed)))
        load(el, take.assetId, position)
      if (el.playbackRate !== speed) el.playbackRate = speed
      const gain = lanePlaybackGain(t, take, loop, time)
      if (el.volume !== gain) el.volume = gain
      if (running && el.paused && (loop || !el.ended)) start(el)
    }
  }
  function update(time: number, force = false) {
    clock.tick(time)
    indicator.textContent = stamp(time)
    const clip = t.clips[index]
    if (portrait && clip?.reframe && offlineSince === undefined) {
      const pose = reframeAt(clip.reframe, clip.in + (time - clip.start) * clip.speed)
      const box = reframeRect(byId.get(clip.assetId)!, pose)
      // CSS cover aligns across the *overflow*, rather than the full image.
      const pos = (start: number, size: number) => (size >= 100 - 1e-8 ? 50 : (start * 100) / (100 - size))
      current().style.objectPosition = pos(box.x, box.width) + '% ' + pos(box.y, box.height) + '%'
    }
    if (clip?.motion && offlineSince === undefined) {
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
    const cue = t.captions[captionAt(time)]
    const n = cue?.emphasis
      ? Math.min(
          9,
          Math.max(
            0,
            Math.floor(
              ((Math.floor(time * rate + 1e-7) - Math.ceil(cue.start * rate - 1e-7)) * 30) / rate + 1e-7,
            ),
          ),
        )
      : 9
    const key = (cue ? cue.id + '@' + n : '') + graphicKey(t, time)
    if (key !== caption) {
      paint(canvas, cue?.text ?? '', cue?.emphasis, n, cue?.captionStyle)
      drawGraphics(canvas, t, time)
      caption = key
    }
    syncAudio(time, force)
  }
  function load(v: HTMLMediaElement, assetId: string, position: number) {
    const asset = byId.get(assetId)!
    if (asset.offline) return
    const url = asset.url
    if (v.src !== url) v.src = url
    if (Math.abs(v.currentTime - position) > 0.001) v.currentTime = position
  }
  function showVideo(c: Timeline['clips'][number], time: number, advance: boolean) {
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
    mainFrames.setSource(v)
    v.style.objectFit = portrait && c.reframe ? 'cover' : ''
    if (!portrait || !c.reframe) v.style.objectPosition = ''
    v.style.transform = 'scale(' + c.zoom + ')'
    v.playbackRate = c.speed
    v.volume = clipPlaybackGain(t, c, time)
    v.muted = muted || separate.has(c)
    if (running && v.paused) start(v)
  }
  // Prepare the next discontinuous source in the spare decoder. Continuous
  // boundaries (volume, speed, split) stay on the same media clock.
  function show(n: number, time: number, advance = false) {
    const c = t.clips[n]
    if (!c) return
    const asset = byId.get(c.assetId)!
    placeholder.hidden = !asset.offline
    if (asset.offline) {
      offlineSince = performance.now() - time * 1000
      mainFrames.setSource()
      current().pause()
      videos[0].style.visibility = videos[1].style.visibility = 'hidden'
      placeholder.querySelector('span')!.textContent = asset.name
    } else {
      offlineSince = undefined
      showVideo(c, time, advance)
    }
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
    if (offlineSince !== undefined) {
      // Placeholder playback uses output seconds. The timeline has already
      // accounted for speed edits, cuts and the overlap of the next shot.
      const now = Math.min(t.duration, (performance.now() - offlineSince) / 1000)
      const target = clipAt(t, now)
      if (now >= t.duration) stop()
      if (target !== index) show(target, now)
      else update(now)
      if (running) frame = requestAnimationFrame(loop)
      return
    }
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
    if (offlineSince !== undefined) offlineSince = performance.now() - clock.time * 1000
    else start(current())
    syncOverlay(clock.time, true)
    syncAudio(clock.time, true)
    frame = requestAnimationFrame(loop)
  }
  for (const v of videos) v.onerror = fail
  paint(canvas, '')
  if (t.duration) {
    seek(clock.time)
    if (playing) clock.play()
  } else {
    stop()
    placeholder.hidden = true
    update(0)
    for (const video of videos) {
      video.style.visibility = 'hidden'
      video.removeAttribute('src')
      video.load()
    }
  }
  return () => {
    mainFrames.setSource()
    running = false
    cancelAnimationFrame(frame)
    for (const v of videos) {
      v.onerror = null
      v.pause()
    }
    for (const { el } of audio) {
      el.pause()
      el.removeAttribute('src')
      el.load()
    }
  }
}

export function Preview({
  placeSticker,
  timeline: t,
  project: p,
  clock,
  original,
  compared,
  toggle,
  proof,
  busy,
  onBands,
  setRate,
  grade,
  reframe,
  track,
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
  // Keep the main track and the edit clock intact. Offline overlays and
  // sounds are also excluded from decoder preloading and proxy lookahead.
  const playable = useMemo(() => {
    const missing = new Set(p.assets.filter((a) => a.offline).map((a) => a.id))
    if (!missing.size) return t
    return {
      ...t,
      overlays: t.overlays?.filter((o) => !missing.has(o.assetId)),
      music: t.music.filter((m) => !missing.has(m.assetId)),
    }
  }, [p.assets, t])
  const quality = usePlaybackQuality(screen, playable, p.assets, clock, playing)
  const mainFrames = useMemo(() => new PreviewFrames(), [t])
  function playbackError(message: string) {
    if (quality.media === p.assets) return error(message)
    quality.change('clear')
    error('流畅预览播放失败，已切回清晰画面。请重试播放。')
  }
  useLayoutEffect(() => {
    const layer = screen.current!
    return player(
      playable,
      quality.media,
      clock,
      layer,
      mainFrames,
      time.current!,
      p.ratio === '9:16',
      muted,
      playing,
      setPlaying,
      playbackError,
    )
  }, [playable, muted, size.width, size.height, quality.media, p.ratio])
  const step = (d: number) => {
    clock.pause()
    clock.seek(stepFrame(t, clock.time, d))
  }
  return (
    <section className="preview pane" ref={container}>
      <div className="preview-title">
        {!original && t.duration > 0 ? (
          <button
            className="fx-preview"
            title="快速播放用于定位和检查图文。点击合成预览查看所有效果与混音"
            onClick={() => proof()}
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
        <div className="preview-selects">
          <button
            type="button"
            className="grade-button"
            aria-label="专业调色"
            title="专业调色 · 白平衡、曲线、HSL 与镜头匹配"
            disabled={!t.duration || original || !!compared || busy}
            onClick={grade}
          >
            <Palette />
            <span>调色</span>
          </button>
          <button
            type="button"
            className="reframe-button"
            aria-label="竖版构图"
            title="竖版构图 · 调整当前片段的 9:16 裁切与跟随"
            disabled={!t.duration || original || !!compared || busy}
            onClick={reframe}
          >
            <Crop />
            <span>构图</span>
          </button>
          <button
            type="button"
            className="tracking-button"
            aria-label="跟踪打码"
            title="跟踪打码 · 马赛克或局部模糊"
            disabled={!t.duration || original || !!compared || busy}
            onClick={track}
          >
            <ScanFace />
            <span>打码</span>
          </button>
          <select
            aria-label="播放画质"
            title="自动模式连续丢帧时生成流畅代理，暂停恢复清晰画面。导出始终使用原片。"
            value={quality.mode}
            onChange={(e) => quality.change(e.target.value as PlaybackMode)}
          >
            <option value="auto">自动</option>
            <option value="smooth">流畅</option>
            <option value="clear">清晰</option>
          </select>
          <select
            aria-label="工程帧率"
            title="工程帧率 · 逐帧编辑、合成预览与默认导出帧率"
            disabled={original || !!compared}
            value={p.fps ?? 30}
            onChange={(e) => {
              clock.pause()
              setRate(Number(e.target.value))
            }}
          >
            {projectRates.map((rate) => (
              <option key={rate} value={rate}>
                {rate} fps
              </option>
            ))}
          </select>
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
      </div>
      <div className="screen-box">
        <div
          className="screen"
          {...stickerZone(placeSticker)}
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
          <div className="preview-offline" hidden role="status">
            <Link2Off />
            <strong>素材离线</strong>
            <span />
          </div>
          {playable.overlays?.some((item) => !item.layer) && (
            <video className="preview-overlay" playsInline preload="auto" muted />
          )}
          {!!playable.overlays?.length && (
            <LayerCanvas
              timeline={playable}
              mainFrames={mainFrames}
              assets={quality.media}
              frame={size}
              clock={clock}
              playing={playing}
              activeLayer={activeLayer}
              pickLayer={original || compared ? undefined : pickLayer}
              transformLayer={original || compared ? undefined : transformLayer}
              error={playbackError}
            />
          )}
          {!!t.fades?.length && <div className="preview-fade" aria-hidden />}
          {playable.effects?.some((o) => o.tracking) && (
            <TrackingPreview project={p} timeline={playable} clock={clock} frames={mainFrames} />
          )}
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
          {quality.feedback && (
            <small className="preview-health" title={quality.feedback}>
              {quality.feedback}
            </small>
          )}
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
          <div hidden={original || !t.duration || !!compared} className="nearby-slot">
            <NearbyProof
              project={p}
              timeline={t}
              clock={clock}
              blocked={playing || busy || original || !!compared}
              open={() => proof(true)}
              frames={captionFrames}
              onBands={onBands}
            />
          </div>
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
