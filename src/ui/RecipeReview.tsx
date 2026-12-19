import { useEffect, useMemo, useState } from 'react'
import { recipeAudit, type RecipeItem, type RecipeReview } from '../core/recipeAudit'
import type { Project, Timeline, Operation } from '../core/types'
import { toOutput } from '../core/timeline'
import { describe, stamp } from './common'
import './RecipeReview.css'

export function useRecipeReview(project: Project, enabled: boolean) {
  const [attempt, retry] = useState(0)
  const [result, update] = useState<{ project: Project; review?: RecipeReview; error?: string }>()
  useEffect(() => {
    if (!enabled) {
      update(undefined)
      return
    }
    let current = true
    window.cutflow.inspectRecipe(project).then(
      (review) => current && update({ project, review }),
      (error) => current && update({ project, error: error.message || '素材检查失败' }),
    )
    return () => {
      current = false
      window.cutflow.cancel('recipe-check')
    }
  }, [enabled, project, attempt])
  return {
    ...(project === result?.project ? result : undefined),
    refresh: () => {
      update(undefined)
      retry((n) => n + 1)
    },
  }
}

type Props = {
  project: Project
  timeline: Timeline
  status: ReturnType<typeof useRecipeReview>
  flat: boolean
  disabled: boolean
  flatten: () => void
  locate: (op: Operation) => void
}

function List({
  rows,
  timeline,
  disabled,
  locate,
}: Pick<Props, 'timeline' | 'disabled' | 'locate'> & { rows: RecipeItem[] }) {
  const [limit, setLimit] = useState(30)
  return (
    <>
      {rows.slice(0, limit).map(({ title, reason, operation }, i) => (
        <div className="recipe-item" key={i}>
          <div>
            <span>{operation ? describe(operation) : title}</span>
            <small>{reason}</small>
          </div>
          {operation && (
            <button type="button" disabled={disabled} onClick={() => locate(operation)}>
              定位 {stamp(toOutput(timeline, operation.start))}
            </button>
          )}
        </div>
      ))}
      {rows.length > limit && (
        <button disabled={disabled} onClick={() => setLimit(limit + 30)}>
          继续查看 · 还有 {rows.length - limit} 项
        </button>
      )}
    </>
  )
}

export function RecipeChecklist({ status, project, timeline, flat, disabled, locate, flatten }: Props) {
  const { review, error, refresh } = status
  const groups = useMemo(
    () => review && recipeAudit(project, timeline, review, flat),
    [project, timeline, review, flat],
  )
  if (!groups)
    return error ? (
      <p role="alert">
        {error}
        <button type="button" onClick={refresh} disabled={disabled}>
          重新检查
        </button>
      </p>
    ) : (
      <p role="status">正在检查原片和工程兼容性…</p>
    )

  const missing = groups.missing.length > 0
  const blocked = !flat && groups.flatten.length > 0
  const labels = {
    missing: '原片异常',
    flatten: flat ? '写入成片' : '需要合成',
    editable: '可编辑保留',
    omitted: '不随工程导出',
  }
  return (
    <section className="recipe-review" aria-label="工程转换检查">
      <div className="recipe-result" role="status">
        {missing
          ? '请恢复原片或重新关联后再导出'
          : blocked
            ? '部分内容无法单独编辑'
            : flat
              ? '合成后仅能编辑整段 MP4'
              : '可导出可编辑工程'}
        {blocked && !missing ? (
          <button className="secondary" disabled={disabled} onClick={flatten}>
            改用合成工程
          </button>
        ) : (
          <button type="button" disabled={disabled} onClick={refresh}>
            重新检查
          </button>
        )}
      </div>
      {(['missing', 'flatten', 'omitted', 'editable'] as const).map((kind) =>
        groups[kind].length ? (
          <details
            key={kind}
            data-group={kind}
            open={kind === 'missing' || (kind === 'flatten' && blocked && !missing)}
          >
            <summary>
              {labels[kind]} · {groups[kind].length} 项
            </summary>
            <List rows={groups[kind]} timeline={timeline} locate={locate} disabled={disabled} />
          </details>
        ) : null,
      )}
    </section>
  )
}
