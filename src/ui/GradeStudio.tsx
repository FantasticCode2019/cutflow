import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Copy, RotateCcw, WandSparkles } from 'lucide-react'
import type { Operation, Project, Timeline } from '../core/types'
import { defaultGrade, readGrade, type Grade } from '../core/grade'
import {
  gradeFrames,
  gradeOperations,
  gradeRanges,
  gradeTargets,
  type GradeRange,
  type GradeTarget,
} from '../core/gradeEdit'
import { definition } from '../core/effects'
import { prepareDraft } from '../core/gradeDraft'
import { matchGrade } from '../core/gradeMatch'
import { Modal, stamp } from './common'
import { GradeControls } from './GradeControls'
import { GradeScopes } from './GradeScopes'
import './gradeStudio.css'

export type GradeSession = {
  primary: GradeTarget
  index: number
  indices: number[]
  fixed: boolean
}
type Props = GradeSession & {
  project: Project
  timeline: Timeline
  time: number
  close: () => void
  save: (operations: Operation[], item?: Operation) => void
}
type Sample = { project: Project; frame: number; image?: ImageData; error?: string }
type Channel = Parameters<typeof window.cutflow.gradeFrame>[2]

function useSample(
  project: Project | undefined,
  frame: number,
  channel: Channel,
): { loading?: boolean; image?: ImageData; error?: string } {
  const [last, set] = useState<Sample>()
  useEffect(() => {
    if (!project) return
    let cancelled = false,
      pending = false
    const timer = setTimeout(
      async () => {
        pending = true
        try {
          const { width, height, data } = await window.cutflow.gradeFrame(project, frame, channel)
          if (!cancelled)
            set({ project, frame, image: new ImageData(new Uint8ClampedArray(data), width, height) })
        } catch (e) {
          if (!cancelled) set({ project, frame, error: (e as Error).message })
        } finally {
          pending = false
        }
      },
      channel === 'grade-preview' ? 110 : 65,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
      if (pending) window.cutflow.cancel(channel)
    }
  }, [project, frame, channel])
  if (!project) return {}
  if (last?.project === project && last.frame === frame) return last
  // Keep the last rendered picture on screen while a slider is moving.
  return { loading: true, image: last?.image }
}

function Frame({ image, label }: { image?: ImageData; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (image) canvas.current?.getContext('2d')?.putImageData(image, 0, 0)
  }, [image])
  return <canvas aria-label={label} ref={canvas} width={image?.width ?? 1} height={image?.height ?? 1} />
}

function spanOf(t: Timeline, range: GradeRange) {
  try {
    return gradeFrames(t, range)
  } catch {
    return undefined
  }
}
// A dry frame can only be graded directly when the correction is the last
// picture adjustment. Let FFmpeg handle other orders and overlapping LUTs.
function canDraft(t: Timeline, primary: GradeTarget, at: number) {
  const ops = t.effects ?? []
  if (primary.existing && primary.existing.status !== 'applied') return false
  const index = primary.existing ? ops.findIndex((o) => o.id === primary.id) : ops.length
  return (
    index >= 0 &&
    !ops.some(
      (o, i) =>
        i !== index &&
        o.start <= at &&
        at < o.end &&
        (o.effect === 'grade' || (i > index && !['图文', '音频'].includes(definition(o.effect).group))),
    )
  )
}

const modes = ['调色后', '旁路', '划像对比', '参考镜头'] as const
const neutral = defaultGrade()

export function GradeStudio({
  project: p,
  timeline: t,
  primary,
  index,
  indices,
  fixed,
  time,
  close,
  save,
}: Props) {
  const span = useMemo(() => gradeFrames(t, primary), [t, primary])
  const [frame, seek] = useState(() => {
    const f = Math.floor(time * span.fps + 1e-7)
    return f >= span.first && f <= span.last ? f : span.middle
  })
  const [selected, select] = useState(indices)
  const [chooser, open] = useState(false)
  const [error, report] = useState('')
  const [note, notify] = useState('')
  const [value, set] = useState(() =>
    primary.existing ? readGrade(primary.existing.params) : defaultGrade(),
  )
  const [mode, view] = useState<(typeof modes)[number]>('调色后')
  const [split, divide] = useState(50)
  const labels = useMemo(() => {
    const names = new Map(p.assets.map((a) => [a.id, a.name]))
    return t.clips.map(
      (c, i) => String(i + 1).padStart(2, '0') + ' · ' + names.get(c.assetId) + ' · ' + stamp(c.start, false),
    )
  }, [p.assets, t])
  const [ref, choose] = useState(() => (index > 0 ? index - 1 : t.clips.length > 1 ? 1 : -1))
  const refSpan = useMemo(() => (ref < 0 ? undefined : spanOf(t, gradeRanges(t, [ref])[0])), [t, ref])
  const [refFrame, setRefFrame] = useState<number>()
  const at = refFrame ?? refSpan?.middle ?? 0
  const dry = useMemo(
    () => (primary.existing ? { ...p, operations: gradeOperations(p, [primary], null) } : p),
    [primary, p],
  )
  const preview = useMemo(() => {
    if (!value.mix || Object.keys(neutral).every((k) => k === 'mix' || neutral[k] === value[k]))
      return undefined
    return { ...p, operations: gradeOperations(p, [primary], [value], true) }
  }, [p, primary, value])
  const before = useSample(dry, frame, 'grade-source')
  const graded = useSample(preview, frame, 'grade-preview')
  const after = preview ? graded : before
  const reference = useSample(refSpan ? p : undefined, at, 'grade-reference')
  const showingRef = mode === '参考镜头'
  const current = showingRef ? reference : mode === '旁路' ? before : after
  const source = before.loading ? undefined : before.image
  const quick = useMemo(() => {
    if (!source || !canDraft(t, primary, frame / span.fps)) return
    const draw = prepareDraft(source.data)
    return (v: Grade) => new ImageData(draw(v), source.width, source.height)
  }, [source, t, primary, frame, span.fps])
  const draft = current === graded && graded.loading ? quick : undefined
  const image = useMemo(() => (draft ? draft(value) : current.image), [draft, value, current.image])
  const activeSpan = showingRef && refSpan ? refSpan : span
  const activeFrame = showingRef ? at : frame
  const pending = current.loading || (mode === '划像对比' && before.loading)
  const failure = current.error || (mode === '划像对比' && before.error)
  const change = (v: Grade) => {
    set(v)
    notify('')
    report('')
    if (showingRef || mode === '旁路') view('调色后')
  }
  const match = () => {
    if (!before.image || !reference.image || before.loading || reference.loading) return
    try {
      change(matchGrade(before.image, reference.image))
      notify('已按参考帧匹配，可继续微调')
      view('划像对比')
    } catch (e) {
      report((e as Error).message)
    }
  }
  const apply = (remove = false) => {
    try {
      const others = selected.filter((i) => i !== index)
      const targets = others.length ? [primary, ...gradeTargets(p, t, gradeRanges(t, others))] : [primary]
      const operations = gradeOperations(p, targets, remove ? null : targets.map(() => value))
      save(
        operations,
        operations.find((o) => o.id === primary.id),
      )
    } catch (e) {
      report((e as Error).message)
    }
  }
  const count = selected.length
  return (
    <Modal title="专业调色" close={close}>
      <div
        className="grade-studio"
        onPointerDown={(e) => {
          if (!(e.target as Element).closest('.grade-dest')) open(false)
        }}
      >
        <div className="grade-bar">
          <div className="grade-clip" title={labels[index]}>
            {fixed
              ? '选定范围 · ' + stamp(span.first / span.fps) + ' – ' + stamp((span.last + 1) / span.fps)
              : labels[index]}
          </div>
          <div className="grade-modes">
            {modes.map((m) => (
              <button
                key={m}
                disabled={m === '参考镜头' && ref < 0}
                aria-pressed={mode === m}
                onClick={() => view(m)}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="grade-ref">
            <select
              aria-label="选择参考镜头"
              value={ref}
              disabled={ref < 0}
              onChange={(e) => {
                choose(+e.target.value)
                setRefFrame(undefined)
                view('参考镜头')
                report('')
                notify('')
              }}
            >
              {ref < 0 && <option value={-1}>暂无其他镜头</option>}
              {labels.map(
                (label, i) =>
                  i !== index && (
                    <option key={i} value={i}>
                      {label}
                    </option>
                  ),
              )}
            </select>
            <button
              className="grade-match"
              disabled={!refSpan || !before.image || !reference.image || before.loading || reference.loading}
              title={reference.error || '按两帧的色彩和亮度生成一套可编辑的参数'}
              onClick={match}
            >
              <WandSparkles />
              匹配参考镜头
            </button>
          </div>
        </div>
        <div className="grade-view">
          <div
            className="grade-stage"
            data-ready={!!current.image && !pending && !failure}
            data-mode={mode}
            data-draft={!!draft}
          >
            <Frame label={mode} image={image} />
            {mode === '划像对比' && (
              <>
                <div className="grade-wipe" style={{ clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }}>
                  <Frame label="调色前" image={before.image} />
                </div>
                <span className="grade-cut" style={{ left: split + '%' }} />
                <input
                  aria-label="对比位置"
                  type="range"
                  min="0"
                  max="100"
                  value={split}
                  onChange={(e) => divide(+e.target.value)}
                />
                <small>旁路</small>
                <small className="grade-right">调色后</small>
              </>
            )}
            {mode === '旁路' && <small>旁路 · 仅跳过当前调色</small>}
            {showingRef && <small>参考 · {labels[ref]}</small>}
            {pending && <small className="grade-wait">{draft ? '快速预览' : '取样中…'}</small>}
            {failure && (
              <div className="grade-fail" role="alert">
                {failure}
              </div>
            )}
          </div>
          <div className="grade-seek">
            <time>{stamp(activeFrame / span.fps)}</time>
            <input
              type="range"
              aria-label={showingRef ? '参考帧' : '调色帧'}
              min={activeSpan.first}
              max={activeSpan.last}
              value={activeFrame}
              onChange={(e) => {
                ;(showingRef ? setRefFrame : seek)(+e.target.value)
                report('')
                notify('')
              }}
            />
            <span>360p · 不含字幕和标题</span>
          </div>
          <GradeScopes image={image} />
        </div>
        <div className="grade-console">
          <GradeControls value={value} change={change} />
        </div>
        <footer>
          {!fixed && labels.length > 1 && (
            <div className="grade-dest">
              <button aria-label="选择应用片段" aria-expanded={chooser} onClick={() => open(!chooser)}>
                <Copy />
                应用范围 · {count} 个片段
                <ChevronDown />
              </button>
              {chooser && (
                <div className="grade-choices">
                  <div>
                    <button onClick={() => select(labels.map((_, i) => i))}>全选片段</button>
                    <button onClick={() => select([index])}>仅当前</button>
                  </div>
                  {labels.map((label, i) => (
                    <label key={i}>
                      <input
                        type="checkbox"
                        disabled={i === index}
                        checked={selected.includes(i)}
                        onChange={(e) =>
                          select(e.target.checked ? [...selected, i] : selected.filter((k) => k !== i))
                        }
                      />
                      <span>{label}</span>
                      {i === index ? '当前' : i === ref ? '参考' : ''}
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
          <button onClick={() => change(defaultGrade())}>
            <RotateCcw />
            全部重置
          </button>
          {primary.existing && count === 1 && (
            <button className="grade-remove" onClick={() => apply(true)}>
              移除调色
            </button>
          )}
          <div className="grade-hint" role={error ? 'alert' : 'status'}>
            {error ||
              (count > 1
                ? '将当前参数复制到所选片段，覆盖同范围的调色'
                : note || (!refSpan && ref >= 0 ? '参考镜头没有可用帧' : reference.error))}
          </div>
          <button onClick={close}>取消</button>
          <button className="primary" onClick={() => apply()} disabled={!preview && !primary.existing}>
            {count > 1 ? '应用到 ' + count + ' 个片段' : primary.existing ? '保存调色' : '应用调色'}
          </button>
        </footer>
      </div>
    </Modal>
  )
}
