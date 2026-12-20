import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  DiamondPlus,
  Pause,
  Play,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { editFps, frameTime, stepFrame } from '../core/editClock'
import { clipReframe, reframeAt, reframeRect, type Reframe } from '../core/reframe'
import type { Clip, Project } from '../core/types'
import { Icon, Modal, stamp } from './common'
import { followReframe } from './reframeFollow'
import './reframeEditor.css'

type Props = {
  project: Project
  clip: Clip
  selection: boolean
  time: number
  llm: string | null
  save: (value: Reframe | undefined, portrait: boolean) => void
  close: () => void
}

type Point = { x: number; y: number }
const middle = { x: 50, y: 50 }
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
const round = (n: number) => Math.round(n * 100) / 100

function Coordinate({
  name,
  value,
  fixed,
  edit,
}: {
  name: string
  value: number
  fixed: boolean
  edit: (v: number) => void
}) {
  const [input, type] = useState<string>()
  return (
    <label title={fixed ? '此方向已占满画面' : '以原画面左上角为起点'}>
      {name}
      <input
        aria-label={name + '中心（%）'}
        disabled={fixed}
        type="number"
        value={fixed ? 50 : (input ?? round(value))}
        min={0}
        max={100}
        step={0.1}
        onBlur={() => type(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onChange={(e) => {
          const { value, valueAsNumber } = e.currentTarget
          if (!value) return type('')
          if (Number.isFinite(valueAsNumber)) {
            const next = clamp(valueAsNumber, 0, 100)
            type(next === valueAsNumber ? value : String(next))
            edit(next)
          }
        }}
      />{' '}
      %
    </label>
  )
}

export function ReframeEditor({ project, clip, selection, time, llm, save, close }: Props) {
  const asset = project.assets.find((a) => a.id === clip.assetId)!
  const duration = clip.end - clip.start
  // Edits follow file time. The scrubber and its labels follow the cut, including speed changes.
  const [position, move] = useState(() =>
    clamp(clip.in + (time - clip.start) * clip.speed, clip.in, clip.out),
  )
  const [draft, setDraft] = useState(() => clipReframe(clip))
  const [beforeAI, backup] = useState<{ value?: Reframe }>()
  const [subject, setSubject] = useState('人物')
  const [portrait, switchRatio] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, warn] = useState('')
  const task = useRef<AbortController | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const output = useRef<HTMLCanvasElement>(null)
  const offset = useRef<Point | null>(null)
  const elapsed = (position - clip.in) / clip.speed
  const keys = draft?.keys ?? []
  const tolerance = (clip.speed * 0.45) / editFps(project.fps)
  const current =
    keys.find((k) => k.time === position) ?? keys.find((k) => Math.abs(k.time - position) <= tolerance)
  const previous = keys.findLast((k) => k.time < (current?.time ?? position))
  const next = keys.find((k) => k.time > (current?.time ?? position))
  const pose = reframeAt(draft ?? middle, position)
  const range = clip.motionRange ?? clip
  const progress = clamp((clip.start + elapsed - range.start) / (range.end - range.start), 0, 1)
  const zoom = clip.zoom * (1 + ((clip.motion ?? 1) - 1) * progress)
  const box = reframeRect(asset, pose, zoom)
  const full = reframeRect(asset, middle)

  // Source and result share one already-prepared decoder, including for GIF and still proxies.
  function draw() {
    const v = video.current!
    const canvas = output.current!
    if (v.readyState < 2 || v.seeking || !v.videoWidth) return
    const x = v.videoWidth / 100,
      y = v.videoHeight / 100
    canvas
      .getContext('2d')
      ?.drawImage(v, box.x * x, box.y * y, box.width * x, box.height * y, 0, 0, canvas.width, canvas.height)
  }
  useLayoutEffect(draw, [position, draft])
  function stop() {
    video.current?.pause()
    setPlaying(false)
  }
  function seek(target: number) {
    stop()
    const at = clamp(target, clip.in, clip.out)
    move(at)
    const v = video.current!
    if (v.readyState) v.currentTime = Math.max(clip.in, Math.min(at, clip.out - 0.0001))
  }
  function tick() {
    const v = video.current!
    if (!v || v.paused || v.seeking) return
    if (v.currentTime >= clip.out) return seek(clip.out)
    move(Math.max(clip.in, v.currentTime))
  }
  useEffect(() => {
    if (!playing) return
    let frame = 0
    function update() {
      tick()
      frame = requestAnimationFrame(update)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [playing, clip])
  async function play() {
    const v = video.current!
    if (playing) return stop()
    if (position >= clip.out - 1e-6 || v.ended) seek(clip.in)
    v.playbackRate = clip.speed
    try {
      await v.play()
    } catch (e) {
      if ((e as Error).name !== 'AbortError') warn('播放失败，请重新打开构图编辑器。')
    }
  }

  function change(value: Reframe) {
    stop()
    warn('')
    setDraft(value)
  }
  function setPoint(point: Point, addKey = false) {
    if (busy) return
    if (!keys.length && !addKey) return change(point)
    if (!current && keys.length >= 64) return warn('最多保留 64 个关键帧，请先删除一帧再调整。')
    const key = { ...point, time: current?.time ?? position }
    const edited = keys
      .filter((k) => k !== current)
      .concat(key)
      .sort((a, b) => a.time - b.time)
    change({ ...(draft ?? middle), keys: edited })
  }
  function removeKey() {
    const remaining = keys.filter((k) => k !== current)
    change(remaining.length ? { ...(draft ?? middle), keys: remaining } : pose)
  }
  function pointer(event: PointerEvent<HTMLDivElement>) {
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect()
    return { x: (100 * (event.clientX - left)) / width, y: (100 * (event.clientY - top)) / height }
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    if (!offset.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const pos = pointer(e)
    setPoint({
      x: clamp(round(pos.x + offset.current.x), full.width / 2, 100 - full.width / 2),
      y: clamp(round(pos.y + offset.current.y), full.height / 2, 100 - full.height / 2),
    })
  }
  function startDrag(e: PointerEvent<HTMLDivElement>) {
    if (busy || e.button !== 0 || !e.isPrimary) return
    stop()
    const { x, y } = pointer(e)
    const inside = x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height
    offset.current = inside ? { x: box.x + box.width / 2 - x, y: box.y + box.height / 2 - y } : { x: 0, y: 0 }
    e.currentTarget.setPointerCapture(e.pointerId)
    if (!inside) drag(e)
  }

  function cancel() {
    task.current?.abort()
    task.current = null
  }
  useLayoutEffect(() => cancel, [])
  async function follow() {
    if (busy || !llm || !subject.trim()) return
    stop()
    warn('')
    const job = new AbortController()
    task.current = job
    setBusy(true)
    try {
      const value = await followReframe(asset, clip, draft, subject.trim(), job.signal)
      if (task.current !== job) return
      backup({ value: draft })
      change(value)
    } catch (e) {
      if (task.current === job) warn((e as Error).message)
    } finally {
      if (task.current === job) {
        task.current = null
        setBusy(false)
      }
    }
  }

  return (
    <Modal title="竖版构图" close={close}>
      <div className="reframe-editor">
        <div className="reframe-panes">
          <div>
            <div className="reframe-heading">
              <b>{selection ? '选区原画面' : '原画面'}</b>
              <span>拖动取景框，或点击要保留的主体</span>
            </div>
            <div className="reframe-view">
              <div
                className="reframe-source"
                aria-label="构图取景区"
                aria-disabled={busy}
                style={{
                  width: 'min(100%, calc(var(--reframe-height) * ' + asset.width / asset.height + '))',
                  aspectRatio: asset.width / asset.height,
                }}
                onPointerDown={startDrag}
                onPointerMove={drag}
                onLostPointerCapture={() => {
                  offset.current = null
                }}
              >
                <video
                  src={asset.url}
                  ref={video}
                  preload="auto"
                  muted
                  playsInline
                  onLoadedMetadata={() => seek(position)}
                  onLoadedData={draw}
                  onSeeked={draw}
                  onPlaying={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onTimeUpdate={tick}
                  onEnded={() => seek(clip.out)}
                  onError={() => warn('无法读取片段，请检查素材连接。')}
                />
                <div
                  className="reframe-box"
                  style={{
                    left: box.x + '%',
                    top: box.y + '%',
                    width: box.width + '%',
                    height: box.height + '%',
                  }}
                />
              </div>
            </div>
          </div>
          <div>
            <div className="reframe-heading">
              <b>竖版预览</b>
              <span>9:16</span>
            </div>
            <canvas className="reframe-result" ref={output} width={432} height={768} aria-label="竖版画面" />
          </div>
        </div>
        <div className="reframe-transport">
          <Icon title={playing ? '暂停片段' : '播放片段'} onClick={() => void play()}>
            {playing ? <Pause /> : <Play />}
          </Icon>
          <time>{stamp(elapsed)}</time>
          <div className="reframe-strip">
            <input
              type="range"
              aria-label="片段时间"
              aria-valuetext={stamp(elapsed)}
              title="左右键逐帧调整，空格键播放或暂停"
              onKeyDown={(e) => {
                if (e.code === 'Space') {
                  e.preventDefault()
                  if (!e.repeat) void play()
                }
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  const target = stepFrame(
                    { duration, fps: project.fps },
                    elapsed,
                    e.key === 'ArrowLeft' ? -1 : 1,
                  )
                  seek(clip.in + target * clip.speed)
                }
              }}
              min={0}
              max={duration}
              step="any"
              value={elapsed}
              onChange={(e) =>
                seek(clip.in + frameTime({ duration, fps: project.fps }, e.target.valueAsNumber) * clip.speed)
              }
            />
            <div>
              {keys.map((k) => (
                <button
                  key={k.time}
                  title={(k.auto ? '自动' : '手动') + '关键帧 · ' + stamp((k.time - clip.in) / clip.speed)}
                  data-auto={!!k.auto}
                  aria-pressed={k === current}
                  style={{ left: (100 * (k.time - clip.in)) / (clip.out - clip.in) + '%' }}
                  onClick={() => seek(k.time)}
                />
              ))}
            </div>
          </div>
          <time>{stamp(duration)}</time>
        </div>
        <fieldset disabled={busy} className="reframe-position">
          <Coordinate
            name="水平"
            value={pose.x}
            fixed={full.width === 100}
            edit={(x) => setPoint({ ...pose, x })}
          />
          <Coordinate
            name="垂直"
            value={pose.y}
            fixed={full.height === 100}
            edit={(y) => setPoint({ ...pose, y })}
          />
          <button onClick={() => setPoint(middle)}>
            <Crosshair />
            居中
          </button>
          <button
            disabled={!draft}
            title="清除草稿中的位置和关键帧，应用前不会改动工程"
            onClick={() => {
              stop()
              setDraft(undefined)
              backup(undefined)
              warn('')
            }}
          >
            重置
          </button>
          <div className="spacer" />
          <small>
            {keys.length
              ? keys.length + ' 个关键帧' + (current ? (current.auto ? ' · 自动' : ' · 手动') : '')
              : '固定位置'}
          </small>
          <Icon title="上一关键帧" disabled={!previous} onClick={() => seek(previous!.time)}>
            <ChevronLeft />
          </Icon>
          <button
            className="secondary"
            disabled={!!current && !current.auto}
            onClick={() => setPoint(pose, true)}
          >
            <DiamondPlus />
            {current?.auto ? '改为手动' : '添加关键帧'}
          </button>
          <Icon title="下一关键帧" disabled={!next} onClick={() => seek(next!.time)}>
            <ChevronRight />
          </Icon>
          <Icon title="删除关键帧" disabled={!current} onClick={removeKey}>
            <Trash2 />
          </Icon>
          <button disabled={!keys.length} onClick={() => change(pose)} title="清除所有关键帧，固定在当前位置">
            固定构图
          </button>
        </fieldset>
        <div className="reframe-follow">
          <label>
            跟随主体
            <input
              type="text"
              aria-label="跟随主体"
              placeholder="人物、商品或演示区域"
              value={subject}
              maxLength={100}
              onChange={(e) => setSubject(e.target.value)}
              disabled={busy || !llm}
            />
          </label>
          {busy ? (
            <button
              className="secondary"
              onClick={() => {
                cancel()
                setBusy(false)
              }}
            >
              取消分析
            </button>
          ) : (
            <button className="secondary" disabled={!llm || !subject.trim()} onClick={() => void follow()}>
              <Sparkles />
              智能跟随
            </button>
          )}
          {beforeAI && !busy && (
            <button
              title="恢复智能跟随前的构图，之后的手动修改也会撤销"
              onClick={() => {
                stop()
                setDraft(beforeAI.value)
                backup(undefined)
                warn('')
              }}
            >
              撤销建议
            </button>
          )}
          <small role="status">
            {busy
              ? '正在分析主体位置…'
              : !llm
                ? '请在设置中心启用支持图片的剪辑模型。'
                : '确认后发送最多 8 张原画缩略图和主体说明，保留手动关键帧。'}
          </small>
        </div>
        {project.operations.some(
          (o) =>
            o.status === 'applied' &&
            o.kind === 'effect' &&
            (o.effect === 'mosaic' || o.effect === 'blur') &&
            o.start < clip.sourceEnd &&
            o.end > clip.sourceStart,
        ) && <small role="note">打码或模糊区域不会随取景框移动，请在合成预览中检查遮挡范围。</small>}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <footer>
          {clip.reframe && (
            <button className="reframe-remove" disabled={busy} onClick={() => save(undefined, false)}>
              移除构图
            </button>
          )}
          <label>
            <input
              type="checkbox"
              checked={portrait}
              disabled={project.ratio === '9:16' || busy}
              onChange={(e) => switchRatio(e.target.checked)}
            />
            切换到 9:16
          </label>
          <small>
            {portrait
              ? selection
                ? '只调整选区构图，整个工程切换画幅'
                : '只调整当前片段构图，整个工程切换画幅'
              : '保留当前比例，竖版导出时生效'}
          </small>
          <div className="spacer" />
          <button onClick={close}>取消</button>
          <button className="primary" disabled={busy} onClick={() => save(draft ?? middle, portrait)}>
            应用构图
          </button>
        </footer>
      </div>
    </Modal>
  )
}
