import { useEffect, useMemo, useState } from 'react'
import { CircleAlert, CircleCheck, RefreshCw } from 'lucide-react'
import { delivery } from '../core/delivery'
import { frameClock } from '../core/encoding'
import { exportPreflight } from '../core/exportPreflight'
import { exportWindow } from '../core/exportRange'
import { frameSize, type Quality } from '../core/frameSize'
import type { PreflightIssue } from '../core/quality'
import { renderInputs } from '../core/renderInputs'
import type { Project, Timeline } from '../core/types'
import { stamp } from './common'
import './quality.css'

export function usePreflight(
  project: Project,
  timeline: Timeline,
  platform: string,
  quality: Quality,
  fps?: number,
  selection?: [number, number],
  batch?: Set<string>,
) {
  const [attempt, setAttempt] = useState(0)
  const [files, setFiles] = useState<{ key: string; missing: string[]; failed?: boolean }>()
  const check = useMemo(() => {
    if (!fps) return
    const target = delivery(project, platform).project
    const issues: PreflightIssue[] = batch
      ? project.assets
          .filter((a) => batch.has(a.id) && a.offline)
          .map((a) => ({
            kind: 'offline',
            blocking: true,
            message: '批量导出使用了离线素材 · ' + a.name,
          }))
      : exportPreflight(target, timeline, frameSize(target, quality), fps, selection)
    if (issues.some((i) => i.blocking)) return { issues }
    const ids =
      batch ??
      renderInputs(
        project.assets,
        timeline,
        frameClock(fps),
        selection ? exportWindow(timeline.duration, fps, selection) : undefined,
      ).ids
    return { issues, key: JSON.stringify([...ids]) }
  }, [project, timeline, platform, quality, fps, selection, batch])
  const key = check?.key
  useEffect(() => {
    if (!key) return
    let active = true
    window.cutflow.qualitySources(JSON.parse(key)).then(
      (missing) => active && setFiles({ key, missing }),
      () => active && setFiles({ key, missing: [], failed: true }),
    )
    return () => {
      active = false
      window.cutflow.cancel('quality-sources')
    }
  }, [key, attempt])
  const issues = check?.issues.slice() ?? []
  const pending = !!key && key !== files?.key
  if (key && key === files?.key) {
    if (files.failed)
      issues.unshift({ kind: 'offline', blocking: true, message: '素材检查失败，请重新检查。' })
    if (files.missing.length) {
      const missing = new Set(files.missing)
      issues.unshift(
        ...project.assets
          .filter((a) => missing.has(a.id))
          .map((a): PreflightIssue => ({
            kind: 'offline',
            blocking: true,
            message: '素材已移动或内容已改变，请重新关联 · ' + a.name,
          })),
      )
    }
  }
  return {
    issues,
    pending,
    blocked: pending || issues.some((i) => i.blocking),
    refresh: () => {
      setFiles(undefined)
      setAttempt((i) => i + 1)
    },
  }
}

export function Preflight({
  checks,
  inspect,
  setInspect,
  disabled,
  seek,
}: {
  checks: ReturnType<typeof usePreflight>
  inspect: boolean
  setInspect: (value: boolean) => void
  disabled: boolean
  seek: (time: number) => void
}) {
  const { issues, pending, blocked } = checks
  const Status = issues.length ? CircleAlert : CircleCheck
  return (
    <div className="preflight">
      <div className="preflight-title">
        <span role="status" data-blocked={blocked && !pending}>
          <Status />
          {pending
            ? '正在核对素材…'
            : issues.length
              ? '导出前检查 · ' + issues.length + ' 项' + (blocked ? '，请先修复' : '，建议复核')
              : '导出前检查通过'}
        </span>
        <button
          type="button"
          disabled={disabled || pending}
          onClick={checks.refresh}
          title="重新检查导出素材"
        >
          <RefreshCw />
          重新检查
        </button>
      </div>
      {!!issues.length && (
        <>
          <ul>
            {issues.map(({ message, blocking, start }, i) => (
              <li key={i} data-blocked={blocking}>
                <span>{message}</span>
                {start !== undefined && (
                  <button type="button" disabled={disabled} onClick={() => seek(start)}>
                    定位 {stamp(start)}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {issues.some((i) => !i.blocking) && (
            <small>字幕与遮挡按画面布局估算，请在预览中确认。提示不影响导出。</small>
          )}
        </>
      )}
      <label title="在本机检查黑场、冻结、长静音和音频峰值。报告见导出队列里的成片质检。">
        <input
          type="checkbox"
          checked={inspect}
          disabled={disabled}
          onChange={(e) => setInspect(e.target.checked)}
        />
        导出后自动质检
      </label>
      <small>在本机检查黑场、冻结、长静音和音频峰值。报告见「导出队列 → 成片质检」。</small>
    </div>
  )
}
