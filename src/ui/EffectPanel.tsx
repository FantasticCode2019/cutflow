import { useMemo, useState, useEffect, useRef } from 'react'
import { Blend, Layers, SlidersHorizontal, Scan, Type, AudioLines, FileUp } from 'lucide-react'
import type { Operation, Project } from '../core/types'
import { effects, definition, effectDraft, parseCube } from '../core/effects'
import { checkEffectDraft, frameEffects } from '../core/effectPreview'
import { defaultVideo } from '../core/mediaRoles'
import { compile } from '../core/timeline'
import { Modal, stamp } from './common'
import { EffectFrame } from './EffectFrame'
import './studio.css'

const icons = [Blend, Layers, SlidersHorizontal, Scan, Type, AudioLines]
const groups = [...new Set(Object.values(effects).map((e) => e.group))]
export function EffectPanel({
  project,
  op,
  selection,
  time,
  apply,
  track,
  openGrade,
  close,
}: {
  project: Project
  op: Operation
  selection?: [number, number]
  time: number
  apply: (o: Operation) => void
  openGrade?: () => void
  track?: (o: Operation) => void
  close: () => void
}) {
  const [draft, setDraft] = useState(op),
    [error, setError] = useState('')
  const [aligning, loading] = useState(false),
    [message, tell] = useState('')
  const epoch = useRef(0)
  useEffect(
    () => () => {
      epoch.current++
      window.cutflow.cancel('sync')
    },
    [],
  )
  function cancelSync() {
    epoch.current++
    if (aligning) window.cutflow.cancel('sync')
    loading(false)
    tell('')
  }
  async function sync() {
    const id = ++epoch.current
    loading(true)
    setError('')
    tell('')
    try {
      const clip = compile(project).clips.find(
        (c) => draft.start >= c.sourceStart && draft.start < c.sourceEnd,
      )
      const other = project.assets.find((a) => a.id === draft.assetId)
      if (!clip || !other) throw Error('请将开始时间设在主轨保留的画面上，并选择副机位')
      const delta = await window.cutflow.align(clip.assetId, other.id)
      if (id !== epoch.current) return
      const offset = clip.in + draft.start - clip.sourceStart + delta
      if (offset < 0 || offset >= other.duration) throw Error('同步点超出副机位时长，请调整开始时间')
      setDraft((o) => ({ ...o, params: { ...o.params, offset: +offset.toFixed(4) } }))
      tell('已对齐原声，副机位相对偏移 ' + delta.toFixed(3) + ' 秒。连续同速镜头内同步有效。')
    } catch (e) {
      if (id === epoch.current) setError((e as Error).message)
    } finally {
      if (id === epoch.current) loading(false)
    }
  }
  const exists = project.operations.some((o) => o.id === op.id)
  const preview = frameEffects.has(draft.effect ?? '')
  const d = definition(draft.effect)
  const total = useMemo(() => compile(project).sourceDuration, [project])
  const patch = (v: Partial<Operation>) => {
    cancelSync()
    setDraft((o) => ({ ...o, ...v }))
    setError('')
  }
  const set = (key: string, v: number | string) => patch({ params: { ...draft.params, [key]: v } })
  const choose = (id: string) => {
    if (id === 'grade' && !exists && openGrade) return openGrade()
    if (id === draft.effect) return
    cancelSync()
    const e = definition(id)
    const start = e.text && time < total ? time : 0
    const [a, b] = e.whole
      ? [0, total]
      : (selection ?? (exists ? [op.start, op.end] : [start, e.text ? Math.min(total, start + 3) : total]))
    const next = effectDraft(id, project, a, b)
    if (id === 'camera') {
      const active = compile(project).clips.find((c) => a >= c.sourceStart && a < c.sourceEnd)
      const candidate = defaultVideo(project, active?.assetId)
      if (candidate) {
        next.assetId = candidate.id
        const t = active ? active.in + a - active.sourceStart : a
        next.params!.offset = t < candidate.duration ? t : 0
      }
    }
    setDraft({ ...next, id: op.id, status: op.status, prompt: op.prompt })
    setError('')
  }
  const check = () => {
    try {
      checkEffectDraft(project, draft)
      apply(draft)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <Modal title={exists ? '编辑效果' : '添加效果'} close={close}>
      <form
        className="fx-studio"
        onSubmit={(e) => {
          e.preventDefault()
          check()
        }}
      >
        <nav aria-label="效果库">
          {groups.map((group, i) => {
            const Symbol = icons[i]
            return (
              <div key={group}>
                <h3>
                  <Symbol />
                  {group}
                </h3>
                {Object.entries(effects)
                  .filter(([, e]) => e.group === group)
                  .map(([id, e]) => (
                    <button
                      type="button"
                      key={id}
                      aria-pressed={id === draft.effect}
                      onClick={() => choose(id)}
                    >
                      {e.title}
                    </button>
                  ))}
              </div>
            )
          })}
        </nav>
        <div className="fx-settings" key={draft.effect}>
          <h2>{d.title}</h2>
          <p>{d.info}</p>
          {track && (draft.effect === 'mosaic' || draft.effect === 'blur') && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                try {
                  checkEffectDraft(project, draft)
                  track(draft)
                } catch (e) {
                  setError((e as Error).message)
                }
              }}
            >
              <Scan />
              跟踪当前片段
            </button>
          )}
          {!d.whole && (
            <>
              <div className="fx-range">
                <small>原片时间 · 秒</small>
                <button type="button" onClick={() => patch({ start: 0, end: total })}>
                  全片
                </button>
                {selection && (
                  <button type="button" onClick={() => patch({ start: selection[0], end: selection[1] })}>
                    选区
                  </button>
                )}
              </div>
              <div className="fx-grid">
                {(['start', 'end'] as const).map((key, i) => (
                  <label key={key}>
                    {i ? '结束' : '开始'}
                    <input
                      type="number"
                      step="any"
                      min="0"
                      required
                      value={Number.isFinite(draft[key]) ? +draft[key].toFixed(6) : ''}
                      onChange={(e) => patch({ [key]: e.target.valueAsNumber })}
                    />
                  </label>
                ))}
              </div>
            </>
          )}
          {d.video && (
            <label>
              视频素材
              <select
                required
                value={draft.assetId ?? ''}
                onChange={(e) => patch({ assetId: e.target.value })}
              >
                <option value="" disabled>
                  请先导入视频
                </option>
                {project.assets
                  .filter((a) => a.kind === 'video')
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {stamp(a.duration)}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {draft.effect === 'camera' && (
            <>
              <button type="button" className="secondary" onClick={aligning ? cancelSync : sync}>
                {aligning ? '取消对齐' : '匹配原声并对齐'}
              </button>
              <p>{message || '比较前 45 秒的共同原声，搜索 ±20 秒偏移。'}</p>
            </>
          )}
          <div className="fx-grid">
            {Object.entries(d.fields).map(([key, f]) => (
              <label className={'choices' in f ? 'fx-choice' : ''} key={key}>
                {f.label}
                {'choices' in f ? (
                  <select value={String(draft.params?.[key])} onChange={(e) => set(key, e.target.value)}>
                    {Object.entries(f.choices).map(([value, title]) => (
                      <option key={value} value={value}>
                        {title}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="number"
                    min={f.min}
                    max={f.max}
                    step={key === 'offset' || key === 'duration' ? 'any' : f.step}
                    required
                    value={Number.isFinite(draft.params?.[key]) ? Number(draft.params![key]) : ''}
                    onChange={(e) => set(key, e.target.valueAsNumber)}
                  />
                )}
              </label>
            ))}
          </div>
          {draft.effect === 'graphic' && draft.params?.style === 'countdown' && (
            <label>
              起始数字
              <input
                type="number"
                min={1}
                max={60}
                required
                value={Number(draft.params.from ?? 5)}
                onChange={(e) => set('from', e.target.valueAsNumber)}
              />
            </label>
          )}
          {d.text && !['progress', 'countdown'].includes(String(draft.params?.style)) && (
            <label>
              显示文字
              <textarea
                placeholder="输入文字"
                required
                maxLength={500}
                value={draft.text ?? ''}
                onChange={(e) => patch({ text: e.target.value })}
              />
            </label>
          )}
          {draft.effect === 'lut' && (
            <label className="cube">
              <FileUp />
              {draft.params?.cube ? '已载入 LUT，点击更换' : '选择 .cube 文件'}
              <input
                type="file"
                accept=".cube"
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  e.target.value = ''
                  const request = ++epoch.current
                  try {
                    if (file.size > 5_000_000) throw Error('文件不能超过 5 MB')
                    const cube = parseCube(await file.text())
                    if (request !== epoch.current) return
                    setDraft((o) => (o.effect === 'lut' ? { ...o, params: { cube } } : o))
                    setError('')
                  } catch (e) {
                    if (request === epoch.current) setError((e as Error).message)
                  }
                }}
              />
            </label>
          )}
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
        </div>
        {preview && <EffectFrame project={project} draft={draft} time={time} />}
        <footer>
          <small>{preview ? '360p 预览 · 按 720p 输出缩放效果' : '应用后可在「合成预览」中检查音画'}</small>
          <div className="spacer" />
          <button type="button" onClick={close}>
            取消
          </button>
          <button disabled={aligning} className="primary">
            {exists ? '保存修改' : '应用效果'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
