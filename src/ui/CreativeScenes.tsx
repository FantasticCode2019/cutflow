import { mediaRoles } from '../core/mediaRoles'
import { useEffect, useRef, useState } from 'react'
import { Lock, Play, Search, X } from 'lucide-react'
import type { Asset } from '../core/types'
import {
  buildMontage,
  descriptions,
  indexes,
  keyWidth,
  keyHeight,
  montage,
  totalSeconds,
  type KeyFrame,
  type Shot,
} from '../core/creative'
import { scenePartSeconds } from '../core/scenes'
import { stamp } from './common'
import type { Work } from './CreativeStudio'

function jpeg(frame: KeyFrame) {
  const canvas = document.createElement('canvas')
  canvas.width = keyWidth
  canvas.height = keyHeight
  const ctx = canvas.getContext('2d')!
  const image = ctx.createImageData(keyWidth, keyHeight)
  image.data.set(frame.pixels)
  ctx.putImageData(image, 0, 0)
  return canvas.toDataURL('image/jpeg', 0.84)
}

type Props = Work & { cutting: boolean }
export function CreativeScenes(props: Props) {
  const roles = mediaRoles(props.project)
  const videos = props.project.assets.filter(
    (a) => a.kind === 'video' && !a.still && roles.get(a.id) !== 'sticker',
  )
  const [choice, choose] = useState(0)
  const [part, setPart] = useState(0)
  const asset = videos[choice] ?? videos[0]
  if (!asset) return <p>请先导入视频。镜头索引可直接分析没有旁白的录屏和演示。</p>
  const parts = Math.ceil(asset.duration / scenePartSeconds)
  return (
    <>
      <div className="creation-row">
        <select
          aria-label="创作视频"
          value={choice}
          onChange={(e) => {
            choose(+e.target.value)
            setPart(0)
          }}
        >
          {videos.map((a, i) => (
            <option key={a.id} value={i}>
              {a.name}
            </option>
          ))}
        </select>
        {parts > 1 && (
          <select aria-label="视频分析区间" value={part} onChange={(e) => setPart(+e.target.value)}>
            {Array.from({ length: parts }, (_, i) => (
              <option key={i} value={i}>
                {stamp(i * scenePartSeconds, false)} –{' '}
                {stamp(Math.min((i + 1) * scenePartSeconds, asset.duration), false)}
              </option>
            ))}
          </select>
        )}
      </div>
      <VideoWindow {...props} key={asset.id + ':' + part} asset={asset} part={part} />
    </>
  )
}

function VideoWindow({
  asset,
  part,
  cutting,
  run,
  apply,
  warn,
  project,
}: Props & { asset: Asset; part: number }) {
  const start = part * scenePartSeconds,
    end = Math.min(start + scenePartSeconds, asset.duration)
  const [shots, store] = useState<Shot[]>([])
  const [selected, select] = useState<number[]>([])
  const [hits, show] = useState<number[]>()
  const [query, search] = useState('')
  const [prompt, describe] = useState('保留操作步骤和结果，缩短等待过程')
  const [goal, target] = useState(Math.min(30, Math.ceil(end - start)))
  const [pins, protect] = useState<Shot[]>([])
  const [from, begin] = useState(start)
  const [until, finish] = useState(Math.min(start + 2, end))
  const [focus, highlight] = useState<Shot>()
  const [read, reading] = useState(false)
  const preview = useRef<HTMLVideoElement>(null)
  const endAt = useRef(0)
  const choices = montage([...pins, ...selected.map((i) => shots[i])], asset.duration)
  const duration = totalSeconds(choices)
  const inMain = project.sequence.filter((id) => id === asset.id).length === 1
  const [trim, trimInstead] = useState(inMain)
  useEffect(() => {
    let open = true
    warn('')
    reading(true)
    void window.cutflow
      .sceneIndex(asset.id, part)
      .then(({ shots }) => {
        if (open) store(shots)
      })
      .catch((e) => {
        if (open) warn(e.message)
      })
      .finally(() => {
        if (open) reading(false)
      })
    return () => {
      open = false
    }
  }, [asset.id, part])
  function index() {
    run('正在本机选取关键画面…', async (progress) => {
      const { frames, token } = await window.cutflow.storyboard(asset.id, part)
      const next: Shot[] = []
      const batchId = crypto.randomUUID()
      for (let i = 0; i < frames.length; i += 8) {
        progress('正在理解镜头 · ' + (i + 1) + ' – ' + Math.min(i + 8, frames.length) + ' / ' + frames.length)
        const batch = frames.slice(i, i + 8)
        const result = await window.cutflow.intelligence('scenes', {
          frames: batch.map(({ time }, k) => ({ id: i + k + 1, time })),
          images: batch.map(jpeg),
          batchId,
          totalFrames: frames.length,
        })
        progress()
        next.push(...descriptions(result, batch, i + 1))
      }
      const saved = await window.cutflow.sceneIndex(asset.id, part, { token, shots: next })
      progress()
      store(saved.shots)
      show(undefined)
      select([])
      highlight(undefined)
    })
  }
  function play(shot: Shot) {
    const video = preview.current!
    highlight(shot)
    begin(shot.start)
    finish(shot.end)
    video.currentTime = shot.start
    endAt.current = shot.end
    void video.play().catch((e) => {
      if (e.name !== 'AbortError') warn('预览失败，请检查素材')
    })
  }
  function ask() {
    const mapped = shots.map((s, k) => ({ id: k + 1, ...s }))
    run(cutting ? '正在选择关键操作…' : '正在匹配镜头…', async (progress) => {
      const cached = await window.cutflow.sceneIndex(asset.id, part)
      progress()
      if (JSON.stringify(cached.shots) !== JSON.stringify(shots)) throw Error('镜头索引已变化，请重新建立')
      const result = cutting
        ? await window.cutflow.intelligence('highlights', {
            prompt,
            targetSeconds: goal,
            shots: mapped,
            required: pins.map(({ start, end }) => ({ start, end })),
          })
        : await window.cutflow.intelligence('searchScenes', { query, shots: mapped })
      progress()
      const indices = indexes(result, shots.length)
      if (cutting) select(indices)
      else show(indices)
      if (indices.length) play(shots[indices[0]])
      else warn('没有匹配镜头，可调整描述或手动选择')
    })
  }
  function toggle(i: number) {
    select(selected.includes(i) ? selected.filter((n) => n !== i) : [...selected, i])
  }
  function pin() {
    if (!(from >= start && until <= end && until > from + 0.01)) return warn('请在当前范围内设置有效起止时间')
    warn('')
    protect(montage([...pins, { start: from, end: until, text: '指定保留' }], asset.duration))
  }
  const ids = shots.map((_, i) => i)
  const visible = cutting ? ids : (hits ?? ids)
  return (
    <>
      <div className="creation-row">
        <small>
          {read
            ? '正在读取本机索引…'
            : shots.length
              ? '本机索引 · ' + shots.length + ' 个片段'
              : '未建立索引'}{' '}
          · 依据原片抽帧，可能含已剪掉的画面。确认后向视觉模型发送最多 40 张缩略图。描述仅在本机缓存，最长 7
          天。
        </small>
        <button disabled={read} className="secondary" onClick={index}>
          {shots.length ? '重建镜头索引' : '建立镜头索引'}
        </button>
      </div>
      <div className="creation-row">
        {cutting ? (
          <>
            <input
              aria-label="剪辑重点"
              maxLength={500}
              value={prompt}
              onChange={(e) => describe(e.target.value)}
              placeholder="要保留的关键操作…"
            />
            <label className="row-check">
              目标秒数
              <input
                type="number"
                min={0.1}
                max={300}
                aria-label="目标秒数"
                value={goal}
                onChange={(e) => target(+e.target.value)}
              />
            </label>
            <button
              className="secondary"
              disabled={!shots.length || !(goal > 0 && goal <= 300)}
              onClick={ask}
            >
              生成粗剪建议
            </button>
          </>
        ) : (
          <>
            <input
              aria-label="镜头描述"
              maxLength={500}
              placeholder="例如，打开设置后切换语言的镜头"
              value={query}
              onChange={(e) => {
                search(e.target.value)
                show(undefined)
              }}
            />
            <button
              className="secondary"
              disabled={!shots.length || !query.trim()}
              onClick={() =>
                show(ids.filter((i) => shots[i].text.toLowerCase().includes(query.toLowerCase())))
              }
            >
              本地查词
            </button>
            <button className="secondary" disabled={!shots.length || !query.trim()} onClick={ask}>
              <Search />
              语义检索
            </button>
            {hits && (
              <button aria-label="显示全部镜头" onClick={() => show(undefined)}>
                <X />
              </button>
            )}
          </>
        )}
      </div>
      <div className="creation-columns">
        <div className="creation-list">
          {!visible.length && (
            <p>
              {shots.length
                ? '未找到匹配项'
                : '建立索引后即可查看镜头描述和时间。不使用模型时，可在素材库按颜色和构图检索场景。'}
            </p>
          )}
          {visible.map((i) => {
            const shot = shots[i]
            return (
              <div key={i} className="creation-row shot">
                {cutting && (
                  <input
                    type="checkbox"
                    aria-label={'保留片段 ' + (i + 1)}
                    checked={selected.includes(i)}
                    onChange={() => toggle(i)}
                  />
                )}
                <button aria-pressed={shot === focus} onClick={() => play(shot)}>
                  <Play />
                  <span>
                    <b>
                      {stamp(shot.start)} – {stamp(shot.end)}
                    </b>
                    {shot.text}
                  </span>
                </button>
              </div>
            )
          })}
        </div>
        <div>
          <video
            ref={preview}
            aria-label="镜头回放"
            src={asset.url}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => {
              e.currentTarget.currentTime = start
            }}
            onTimeUpdate={(e) => {
              const v = e.currentTarget
              if (endAt.current && v.currentTime >= endAt.current) {
                v.pause()
                endAt.current = 0
              }
            }}
          />
          {cutting ? (
            <>
              <small>必须保留的原片区间（秒）</small>
              <div className="creation-row">
                <input
                  aria-label="保留起点"
                  type="number"
                  min={start}
                  max={end}
                  step=".1"
                  value={from}
                  onChange={(e) => begin(+e.target.value)}
                />
                <input
                  aria-label="保留终点"
                  type="number"
                  min={start}
                  max={end}
                  step=".1"
                  value={until}
                  onChange={(e) => finish(+e.target.value)}
                />
                <button className="secondary" onClick={pin}>
                  <Lock />
                  保留
                </button>
              </div>
              <div className="pinned">
                {pins.map((p) => (
                  <div className="creation-row" key={p.start}>
                    <button onClick={() => play(p)}>
                      <Play />
                      {stamp(p.start)} – {stamp(p.end)}
                    </button>
                    <button aria-label="移除保留区间" onClick={() => protect(pins.filter((s) => s !== p))}>
                      <X />
                    </button>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p>点击结果定位并播放原片。确认后可将该片段追加到成片末尾。</p>
          )}
        </div>
      </div>
      {cutting ? (
        <footer>
          <small className={duration > goal + 0.001 ? 'error' : ''}>
            原片合计 {duration.toFixed(2)} 秒{duration > goal + 0.001 ? ' · 已超出目标，可取消部分勾选' : ''}
          </small>
          <label className="row-check">
            <input
              type="checkbox"
              disabled={!inMain}
              checked={trim}
              onChange={(e) => trimInstead(e.target.checked)}
            />
            仅精简主轨所选区间
          </label>
          <button
            className="primary"
            disabled={!choices.length}
            onClick={() =>
              apply(
                () => buildMontage(project, asset, choices, trim ? 'trim' : 'append', { start, end }),
                '演示粗剪 · ' + asset.name,
              )
            }
          >
            {trim ? '应用粗剪' : '追加所选片段'}
          </button>
        </footer>
      ) : (
        <footer>
          <small>{visible.length} 个镜头</small>
          <button
            className="primary"
            disabled={!focus || !visible.some((i) => shots[i] === focus)}
            onClick={() =>
              apply(
                () => buildMontage(project, asset, [focus!], 'append', { start, end }),
                '追加镜头 · ' + asset.name,
              )
            }
          >
            追加当前镜头
          </button>
        </footer>
      )}
    </>
  )
}
