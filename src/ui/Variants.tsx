import { useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Check, History, Plus, Scissors, Trash2 } from 'lucide-react'
import { editSnapshot } from '../core/document'
import { compile } from '../core/timeline'
import type { Project, Timeline, Variant } from '../core/types'
import { Icon, stamp } from './common'
import { Shorts } from './Shorts'
import './Variants.css'

interface Props {
  project: Project
  llm: string | null
  pause: () => void
  compared?: Variant
  compare: (variant?: Variant) => void
  commit: (change: Partial<Project>, action: string) => Timeline | undefined
  history: { project: Project; action: string }[]
  restore: (index: number) => void
}

const limit = 30

export default function Variants({
  project,
  llm,
  pause,
  compared,
  compare,
  commit,
  history,
  restore,
}: Props) {
  const [shorts, showShorts] = useState(false)
  // A late recommendation must never be applied to a newer edit or another project.
  useLayoutEffect(() => showShorts(false), [project, llm])
  const [name, setName] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const versions = project.versions ?? []
  const full = versions.length >= limit
  const unavailable = full
    ? '已保存 30 个方案，请先删除一个'
    : !project.sequence.length
      ? '添加视频后即可保存方案'
      : ''
  const snapshots = useMemo(
    () =>
      [...(project.versions ?? [])].reverse().map((variant) => ({
        variant,
        duration: compile({ ...project, ...editSnapshot(variant) }).duration,
      })),
    [project.assets, project.versions],
  )

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim() || unavailable) return
    // Capture only the edit decision list and transcript, never the media or nested snapshots.
    const variant: Variant = {
      id: crypto.randomUUID(),
      name: name.trim(),
      ...structuredClone(editSnapshot(project)),
    }
    if (compared) compare()
    commit({ versions: [...versions, variant] }, '保存方案 · ' + variant.name)
    setName('')
    if (list.current) list.current.scrollTop = 0
  }

  function adopt(variant: Variant) {
    if (compared) compare()
    commit(editSnapshot(variant), '采用方案 · ' + variant.name)
  }

  function remove(variant: Variant) {
    if (!window.confirm('删除方案「' + variant.name + '」吗？当前剪辑和素材会保留。')) return
    if (compared?.id === variant.id) compare()
    commit({ versions: versions.filter((v) => v.id !== variant.id) }, '删除方案 · ' + variant.name)
  }

  function saveShorts(added: Variant[]) {
    if (!commit({ versions: [...versions, ...added] }, '长片拆短片 · ' + added.length + ' 个方案'))
      throw Error('无法保存方案，请检查工程后重试')
    showShorts(false)
    if (list.current) list.current.scrollTop = 0
  }

  return (
    <>
      {shorts && (
        <Shorts
          project={project}
          llm={llm}
          remaining={limit - versions.length}
          save={saveShorts}
          close={() => showShorts(false)}
        />
      )}
      <div className="variant-panel">
        <div className="variant-heading">
          <h2>剪辑方案</h2>
          <small>
            {versions.length} / {limit}
          </small>
          <button
            className="variant-shorts"
            disabled={!!unavailable}
            title={unavailable || '从当前剪辑的逐字稿推荐多条短片'}
            onClick={() => {
              pause()
              if (compared) compare()
              showShorts(true)
            }}
          >
            <Scissors />
            长片拆短片
          </button>
        </div>
        <form onSubmit={save}>
          <input
            aria-label="方案名称"
            placeholder="方案名称"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={30}
            disabled={!!unavailable}
          />
          <button
            type="submit"
            className="secondary"
            disabled={!!unavailable || !name.trim()}
            title="保存当前剪辑为方案"
          >
            <Plus />
            保存
          </button>
        </form>
        {unavailable || !versions.length ? (
          <small className="variant-hint">{unavailable || '保存当前剪辑，修改后可对比两个版本。'}</small>
        ) : null}
        {!!versions.length && (
          <div ref={list} className="variant-list" role="list" aria-label="已保存的方案">
            {snapshots.map(({ variant, duration }) => {
              const active = variant.id === compared?.id
              return (
                <div key={variant.id} role="listitem" className={'variant-row' + (active ? ' chosen' : '')}>
                  <div>
                    <span title={variant.name}>{variant.name}</span>
                    <small>
                      {stamp(duration, false)} · {variant.ratio === 'original' ? '原比例' : variant.ratio}
                    </small>
                  </div>
                  <button
                    aria-pressed={active}
                    title={active ? '返回当前剪辑' : '与当前剪辑对比'}
                    onClick={() => compare(active ? undefined : variant)}
                  >
                    {active ? '返回' : '对比'}
                  </button>
                  <button onClick={() => adopt(variant)} title="使用此方案替换当前剪辑，可撤销">
                    采用
                  </button>
                  <Icon title={'删除方案「' + variant.name + '」'} onClick={() => remove(variant)}>
                    <Trash2 />
                  </Icon>
                </div>
              )
            })}
          </div>
        )}
        <div className="variant-heading variant-history-heading">
          <h2>
            <History />
            编辑历史
          </h2>
          <small title="保存工程时会在文件大小限制内保留最近 10 步">最近 {history.length} 步</small>
        </div>
        <div className="variant-history">
          {[...history].reverse().map(({ project: entry, action }, index) => (
            <button
              key={entry.revision}
              disabled={index === 0}
              title={index === 0 ? '当前版本 · ' + action : '恢复到 · ' + action}
              onClick={() => {
                if (compared) compare()
                restore(history.length - index - 1)
              }}
            >
              <small>v{entry.revision}</small>
              <span>{action}</span>
              {!index && <Check />}
            </button>
          ))}
        </div>
      </div>
    </>
  )
}
