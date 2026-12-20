import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { templates } from '../core/delivery'
import {
  maxWorkflowRenders,
  newWorkflow,
  stepLimits,
  type FolderWorkflow,
  type WorkflowRender,
  type WorkflowStep,
} from '../core/folderWorkflow'
import { Icon, labels } from './common'
import './workflowFields.css'

type Props = { draft: FolderWorkflow; change: (patch: Partial<FolderWorkflow>) => void }
type Kind = WorkflowStep['kind']
const kinds: Kind[] = ['caption', 'cut', 'split', 'speed', 'volume', 'fade', 'motion', 'zoom']
const defaults: Partial<Record<Kind, number>> = { speed: 1.5, volume: 0.5, motion: 1.2, zoom: 1.25 }
const clocks = '原片按素材时间计时，成片按此前步骤处理后的时间计时。'

// Rebuild on type changes. A split has no end field and a caption cannot
// carry a numeric value from a previous edit.
function newStep(kind: Kind, previous?: WorkflowStep): WorkflowStep {
  const start = previous?.start || 0
  const clock = previous?.clock ?? (previous ? 'source' : 'output')
  if (kind === 'split') return { kind, clock, start: start > 0 ? start : 1 }
  const end = previous?.end !== undefined && previous.end > start ? previous.end : start + 2
  const value = defaults[kind]
  return {
    kind,
    clock,
    start,
    end,
    ...(kind === 'caption' && { text: '{name}' }),
    ...(value !== undefined && { value }),
  }
}

function Numeric({
  label,
  field,
  value,
  min = 0,
  max,
  unit,
  update,
}: {
  label: string
  field: 'start' | 'end' | 'value'
  value?: number
  min?: number
  max?: number
  unit?: string
  update: (v: number) => void
}) {
  return (
    <div className="wf-number">
      <input
        type="number"
        aria-label={label}
        data-field={field}
        min={min}
        max={max}
        step="any"
        required
        value={Number.isFinite(value) ? value : ''}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => update(e.currentTarget.valueAsNumber)}
      />
      {unit && <span aria-hidden="true">{unit}</span>}
    </div>
  )
}

export function WorkflowSteps({ draft: { steps }, change }: Props) {
  function patch(i: number, next: WorkflowStep) {
    change({ steps: steps.map((step, index) => (index === i ? next : step)) })
  }
  function move(i: number, by: -1 | 1) {
    const reordered = steps.slice()
    reordered[i] = steps[i + by]
    reordered[i + by] = steps[i]
    change({ steps: reordered })
  }
  return (
    <section className="workflow-fields workflow-steps" aria-label="剪辑步骤">
      <div className="wf-title">
        <h3>剪辑步骤</h3>
        {steps.length > 0 && <small title={clocks}>按顺序执行，成片时间随前序步骤变化</small>}
        <button type="button" onClick={() => change({ steps: [...steps, newStep('caption')] })}>
          <Plus />
          添加步骤
        </button>
      </div>
      {!steps.length ? (
        <div className="wf-empty">暂未添加剪辑步骤，将直接转码整段视频。</div>
      ) : (
        <>
          <div className="wf-step-line wf-columns" aria-hidden="true">
            <span />
            <span>操作</span>
            <span title={clocks}>时间轴</span>
            <span>开始秒数</span>
            <span>结束秒数</span>
            <span>参数</span>
          </div>
          {steps.map((step, i) => {
            const n = i + 1,
              title = '第 ' + n + ' 步'
            const split = step.kind === 'split'
            const range = stepLimits[step.kind]
            const volume = step.kind === 'volume'
            const scale = volume ? 100 : 1
            return (
              <div
                key={i}
                role="group"
                aria-label={title}
                data-workflow-step={n}
                className="wf-step-line wf-item"
              >
                <span className="wf-order">{n}</span>
                <select
                  aria-label={title + '操作'}
                  data-field="kind"
                  value={step.kind}
                  onChange={(e) => patch(i, newStep(e.currentTarget.value as Kind, step))}
                >
                  {kinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {labels[kind]}
                    </option>
                  ))}
                </select>
                <select
                  title={clocks}
                  aria-label={title + '时间轴'}
                  data-field="clock"
                  value={step.clock ?? 'source'}
                  onChange={(e) =>
                    patch(i, { ...step, clock: e.currentTarget.value as WorkflowStep['clock'] })
                  }
                >
                  <option value="output">成片</option>
                  <option value="source">原片</option>
                </select>
                <Numeric
                  field="start"
                  label={title + (split ? '分割秒数' : '开始秒数')}
                  value={step.start}
                  update={(start) =>
                    patch(i, split ? { kind: 'split', clock: step.clock, start } : { ...step, start })
                  }
                />
                {split ? (
                  <span className="wf-empty-cell">—</span>
                ) : (
                  <Numeric
                    field="end"
                    label={title + '结束秒数'}
                    value={step.end}
                    update={(end) => patch(i, { ...step, end })}
                  />
                )}
                {range ? (
                  <Numeric
                    field="value"
                    label={title + labels[step.kind] + (volume ? '百分比' : '倍数')}
                    value={
                      step.value === undefined
                        ? undefined
                        : volume
                          ? Number((step.value * scale).toFixed(6))
                          : step.value
                    }
                    min={range[0] * scale}
                    max={range[1] * scale}
                    unit={volume ? '%' : '×'}
                    update={(v) => patch(i, { ...step, value: v / scale })}
                  />
                ) : (
                  <span className="wf-empty-cell">—</span>
                )}
                <div className="wf-actions">
                  <Icon title={'上移' + title} disabled={!i} onClick={() => move(i, -1)}>
                    <ArrowUp />
                  </Icon>
                  <Icon title={'下移' + title} disabled={n === steps.length} onClick={() => move(i, 1)}>
                    <ArrowDown />
                  </Icon>
                  <Icon
                    title={'删除' + title}
                    className="wf-remove"
                    onClick={() => change({ steps: steps.filter((_, k) => k !== i) })}
                  >
                    <Trash2 />
                  </Icon>
                </div>
                {step.kind === 'caption' && (
                  <label className="wf-caption">
                    字幕文字
                    <input
                      aria-label={title + '字幕文字'}
                      type="text"
                      data-field="text"
                      value={step.text ?? ''}
                      required
                      placeholder="输入字幕，可用 {name} 和 {index}"
                      onChange={(e) => patch(i, { ...step, text: e.currentTarget.value })}
                    />
                  </label>
                )}
              </div>
            )
          })}
        </>
      )}
    </section>
  )
}

const rates = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60]
const additionalRates = Array.from({ length: 37 }, (_, n) => n + 24).filter((rate) => !rates.includes(rate))
const defaultProject = newWorkflow().project
function nextRender(renders: WorkflowRender[]): WorkflowRender {
  const names = new Set(renders.map((r) => r.file.trim().toLowerCase()))
  let n = renders.length + 1
  while (names.has('{index}-{name}-v' + n + '.mp4')) n++
  const last = renders.at(-1)
  return {
    file: '{index}-{name}-v' + n + '.mp4',
    template: 'current',
    height: last?.height ?? 1080,
    codec: last?.codec ?? 'h264',
  }
}

export function WorkflowOutputs({ draft: { renders, project, fps, ratio }, change }: Props) {
  const [savedName, remember] = useState(defaultProject)
  // A temporary empty field while renaming must not toggle project saving.
  const [cleared, clear] = useState(false)
  function patch(i: number, partial: Partial<WorkflowRender>) {
    change({ renders: renders.map((render, index) => (index === i ? { ...render, ...partial } : render)) })
  }
  return (
    <section className="workflow-fields workflow-outputs" aria-label="输出版本">
      <div className="wf-title">
        <h3>输出版本</h3>
        <small>{'{index} 为序号，{name} 为原文件名（不含扩展名）'}</small>
        <button
          type="button"
          disabled={renders.length >= maxWorkflowRenders}
          onClick={() => change({ renders: [...renders, nextRender(renders)] })}
        >
          <Plus />
          添加版本
        </button>
      </div>
      <div className="wf-render-line wf-columns" aria-hidden="true">
        <span />
        <span>文件名</span>
        <span>平台模板</span>
        <span>分辨率</span>
        <span>编码</span>
      </div>
      {renders.map((render, i) => {
        const title = '版本 ' + (i + 1)
        return (
          <div
            className="wf-render-line wf-item"
            role="group"
            key={i}
            aria-label={title}
            data-workflow-render={i + 1}
          >
            <span className="wf-order">{i + 1}</span>
            <input
              type="text"
              required
              data-field="file"
              aria-label={title + '文件名'}
              value={render.file}
              title={render.file}
              placeholder="{index}-{name}.mp4"
              onChange={(e) => patch(i, { file: e.currentTarget.value })}
            />
            <select
              aria-label={title + '平台模板'}
              data-field="template"
              value={render.template}
              onChange={(e) => patch(i, { template: e.currentTarget.value })}
            >
              {Object.entries(templates).map(([id, t]) => (
                <option value={id} key={id}>
                  {t.label} · {t.ratio ?? (ratio === 'original' ? '原始画幅' : ratio)}
                </option>
              ))}
            </select>
            <select
              aria-label={title + '分辨率'}
              data-field="height"
              value={render.height}
              onChange={(e) =>
                patch(i, { height: Number(e.currentTarget.value) as WorkflowRender['height'] })
              }
            >
              {[720, 1080, 2160].map((h) => (
                <option value={h} key={h}>
                  {h}p
                </option>
              ))}
            </select>
            <select
              aria-label={title + '编码'}
              data-field="codec"
              value={render.codec}
              onChange={(e) => patch(i, { codec: e.currentTarget.value as WorkflowRender['codec'] })}
            >
              <option value="h264">H.264</option>
              <option value="hevc">HEVC</option>
            </select>
            <Icon
              className="wf-remove"
              title={'删除' + title}
              disabled={renders.length <= 1}
              onClick={() => change({ renders: renders.filter((_, j) => i !== j) })}
            >
              <Trash2 />
            </Icon>
          </div>
        )
      })}
      <div className="wf-project">
        <label>
          <input
            type="checkbox"
            checked={!!project}
            onChange={(e) => {
              if (project) remember(project)
              clear(false)
              change({ project: e.currentTarget.checked ? savedName : '' })
            }}
          />
          保存工程
        </label>
        <input
          type="text"
          aria-label="工程文件名"
          data-field="project"
          value={cleared ? '' : project}
          title={project}
          required
          disabled={!project}
          placeholder={defaultProject}
          onBlur={() => clear(false)}
          onChange={(e) => {
            clear(!e.currentTarget.value)
            if (e.currentTarget.value) change({ project: e.currentTarget.value })
          }}
        />
        <label>
          工程画幅
          <select
            data-field="ratio"
            value={ratio}
            onChange={(e) => change({ ratio: e.currentTarget.value as FolderWorkflow['ratio'] })}
          >
            <option value="original">原始</option>
            <option value="16:9">16:9</option>
            <option value="9:16">9:16</option>
            <option value="1:1">1:1</option>
          </select>
        </label>
        <label>
          帧率
          <select
            data-field="fps"
            value={fps}
            onChange={(e) => change({ fps: Number(e.currentTarget.value) })}
          >
            {rates.map((rate) => (
              <option value={rate} key={rate}>
                {rate}
              </option>
            ))}
            <optgroup label="其他帧率">
              {additionalRates.map((rate) => (
                <option value={rate} key={rate}>
                  {rate}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
      </div>
    </section>
  )
}
