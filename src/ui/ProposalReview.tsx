import { useEffect, useRef, useMemo, useState } from 'react'
import { stickerImports } from './stickerImports'
import { outputSpan } from '../core/timeline'
import { Headphones, Pencil } from 'lucide-react'
import { auditionRange, openProposal, previewProposal, type ProposalStep } from '../core/proposal'
import type { ProjectOrigin } from '../core/bridge'
import type { Operation, Project } from '../core/types'
import { Icon, Modal, describe, stamp } from './common'
import { Edit, Proof } from './Dialogs'
import { EffectPanel } from './EffectPanel'
import './planReview.css'
import './proposalReview.css'

type Review = Awaited<ReturnType<typeof openProposal>> & { base: Project; origin: ProjectOrigin }
const all = (steps: ProposalStep[]) => new Set(steps.map((_, i) => i + 1))

export default function ProposalReview({
  busy,
  project,
  origin,
  locate,
  commit,
  close,
}: {
  busy: (running: boolean) => void
  project: Project
  origin?: ProjectOrigin
  locate: (op: Operation) => void
  commit: (value: Partial<Project>, title: string) => unknown
  close: () => void
}) {
  const [review, setReview] = useState<Review>()
  const [reading, setReading] = useState(false)
  const [filename, showFilename] = useState('')
  const [issue, setIssue] = useState('')
  const [steps, update] = useState<ProposalStep[]>([])
  const [selected, select] = useState(new Set<number>())
  const [limit, more] = useState(80)
  const [active, focus] = useState('')
  const [editing, edit] = useState<Operation>()
  const [lineCount, showLines] = useState(20)
  const [audition, listen] = useState<'before' | 'after'>()

  const imports = useRef<ReturnType<typeof stickerImports>>(undefined)
  useEffect(() => () => imports.current?.release(), [])
  async function load(file: File) {
    imports.current?.release()
    const pending = stickerImports(window.cutflow)
    imports.current = pending
    setReading(true)
    showFilename(file.name)
    setIssue('')
    setReview(undefined)
    try {
      if (file.size > 16 * 1024 * 1024) throw Error('请选择 16 MB 以内的提案文件')
      if (!origin) throw Error('请打开生成提案时的 .cutflow 工程。')
      // A desktop save can advance the disk revision without a new undo row.
      const proposal = await openProposal(
        { ...project, revision: origin.revision },
        JSON.parse(await file.text()),
        origin,
        undefined,
        pending.load,
      )
      setReview({ ...proposal, base: project, origin })
      update(proposal.steps)
      select(all(proposal.steps))
      focus('')
      more(80)
      showLines(20)
    } catch (e) {
      pending.release()
      setIssue(e instanceof SyntaxError ? '无法解析提案，请选择 JSON 文件' : (e as Error).message)
    } finally {
      setReading(false)
    }
  }

  const result = useMemo(() => {
    if (!review) return {}
    if (review.base !== project || origin !== review.origin) return { error: '工程已修改，请重新加载提案。' }
    if (!selected.size) return { error: '请至少勾选一项。' }
    try {
      return { preview: previewProposal(project, steps, selected, review.added) }
    } catch (e) {
      return { error: (e as Error).message }
    }
  }, [project, origin, review, steps, selected])
  const { preview } = result
  const activeIndex = steps.findIndex((s) => s.kind === 'operation' && s.op.id === active)
  const step = steps[activeIndex]
  const target = step?.kind === 'operation' ? step.op : undefined
  const timeline = audition === 'after' ? preview?.nextTimeline : preview?.currentTimeline
  const range = useMemo(() => timeline && auditionRange(timeline, target), [timeline, target])
  const label = target ? '第 ' + (activeIndex + 1) + ' 项' : '开头'
  if (audition && preview && timeline && range)
    return (
      <Proof
        subject={label + (audition === 'after' ? ' · 勾选后的效果' : ' · 当前剪辑')}
        project={audition === 'after' ? preview.next : project}
        timeline={timeline}
        time={range[0]}
        selection={range}
        busy={busy}
        close={() => listen(undefined)}
      />
    )

  function accept() {
    if (!preview) return
    const { operations, ratio, transcript, assets, mediaRoles } = preview.next
    if (
      commit({ operations, ratio, transcript, assets, mediaRoles }, '采纳剪辑提案 · ' + selected.size + ' 项')
    ) {
      imports.current?.release(preview.next)
      close()
    }
  }

  if (editing) {
    const props = {
      op: editing,
      project: preview?.next ?? project,
      close: () => edit(undefined),
      apply: (op: Operation) => {
        update(
          steps.map((step) =>
            step.kind === 'operation' && step.op.id === op.id
              ? { ...step, op: { ...op, autoPlan: undefined } }
              : step,
          ),
        )
        edit(undefined)
      },
    }
    return editing.kind === 'effect' ? (
      <EffectPanel {...props} time={editing.start} />
    ) : (
      <Edit
        {...props}
        exists={editing.kind !== 'cut' && props.project.operations.some((op) => op.id === editing.id)}
      />
    )
  }
  return (
    <Modal title="审阅剪辑提案" close={close}>
      <div className="plan-review proposal-review">
        <p>选择从本工程生成的提案 JSON。点击指令定位并试听前后效果。只采纳勾选项，可整批撤销。</p>
        <label className="proposal-file">
          <span>{filename ? '更换提案' : '选择提案'}</span>
          <small title={filename}>{filename || 'JSON 文件，最大 16 MB'}</small>
          <input
            aria-label="选择剪辑提案"
            type="file"
            accept=".json,application/json"
            disabled={reading}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (file) void load(file)
            }}
          />
        </label>
        {reading && <p role="status">正在校验工程和提案…</p>}
        {issue && (
          <p role="alert" className="error">
            {issue}
          </p>
        )}
        {review && (
          <>
            <details>
              <summary>
                {review.task === 'plan' ? '模型规划' : '智能粗剪'} · 工程版本 {review.revision} ·
                核对原提案摘要
              </summary>
              <code>{review.digest}</code>
            </details>
            <div className="plan-counts">
              <button onClick={() => select(selected.size === steps.length ? new Set() : all(steps))}>
                {selected.size === steps.length ? '全不选' : '全选'}
              </button>
              <span>
                {selected.size} / {steps.length} 项
              </span>
              {preview && (
                <>
                  <span>
                    {stamp(preview.before.duration)} → {stamp(preview.after.duration)}
                  </span>
                  <span>
                    字幕 {preview.before.captions} → {preview.after.captions}
                  </span>
                </>
              )}
              {steps !== review.steps && <button onClick={() => update(review.steps)}>还原编辑</button>}
            </div>
            {preview && (
              <div className="proposal-audition">
                <Headphones size={15} aria-hidden />
                <span>{label} · 最长 12 秒</span>
                <button className="secondary" onClick={() => listen('before')}>
                  试听当前剪辑
                </button>
                <button
                  className="secondary"
                  disabled={!!target && !selected.has(activeIndex + 1)}
                  onClick={() => listen('after')}
                >
                  试听勾选效果
                </button>
              </div>
            )}
            {result.error && (
              <p className="error" role="alert">
                {result.error}
              </p>
            )}
            <div className="plan-events">
              {steps.slice(0, limit).map((step, i) => {
                const index = i + 1
                const sticker =
                  step.kind === 'operation' && step.op.layer?.sticker ? step.op.layer : undefined
                const span =
                  step.kind === 'operation' && sticker && preview
                    ? outputSpan(preview.currentTimeline, step.op.start, step.op.end)
                    : undefined
                return (
                  <div key={index} className="proposal-step">
                    <label>
                      <input
                        type="checkbox"
                        checked={selected.has(index)}
                        aria-label={'采纳步骤 ' + index}
                        onChange={(e) => {
                          const next = new Set(selected)
                          if (e.target.checked) next.add(index)
                          else next.delete(index)
                          select(next)
                        }}
                      />
                      {index}
                    </label>
                    {step.kind === 'ratio' ? (
                      <span>
                        画面比例 · {project.ratio} → {step.value}
                      </span>
                    ) : step.kind === 'transcript' ? (
                      <details>
                        <summary>导入逐字稿 · {step.cues.length} 句</summary>
                        {step.cues.slice(0, lineCount).map((c) => (
                          <p key={c.id}>
                            {stamp(c.start)}　{c.text}
                          </p>
                        ))}
                        {lineCount < step.cues.length && (
                          <button onClick={() => showLines(lineCount + 40)}>显示更多语句</button>
                        )}
                      </details>
                    ) : (
                      <>
                        <button
                          className="proposal-locate"
                          aria-pressed={active === step.op.id}
                          onClick={() => {
                            focus(step.op.id)
                            locate(step.op)
                          }}
                        >
                          <span>
                            {step !== review.steps[i] && <strong>已编辑 · </strong>}
                            {step.replace && <strong>替换 · </strong>}
                            {describe(step.op)}
                            {step.op.assetId &&
                              ' · ' +
                                (
                                  project.assets.find((a) => a.id === step.op.assetId) ??
                                  review.added.find((a) => a.id === step.op.assetId)
                                )?.name}
                          </span>
                          <small>
                            {stamp(span?.start ?? step.op.start)} – {stamp(span?.end ?? step.op.end)}
                            {sticker &&
                              ' · 中心 ' +
                                sticker.x +
                                '%, ' +
                                sticker.y +
                                '% · ' +
                                (sticker.keys?.length ?? 0) +
                                ' 个关键帧'}
                          </small>
                        </button>
                        {!sticker && (
                          <Icon title={'编辑步骤 ' + index} onClick={() => edit(step.op)}>
                            <Pencil />
                          </Icon>
                        )}
                      </>
                    )}
                  </div>
                )
              })}
              {limit < steps.length && <button onClick={() => more(limit + 80)}>显示更多步骤</button>}
            </div>
          </>
        )}
      </div>
      <footer>
        <button className="secondary" onClick={close}>
          取消
        </button>
        <button className="primary" disabled={!preview} onClick={accept}>
          采纳所选步骤
        </button>
      </footer>
    </Modal>
  )
}
