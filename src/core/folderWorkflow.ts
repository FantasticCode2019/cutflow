import { templates } from './delivery'
import { isFrameRate } from './encoding'
import type { Project } from './types'

export type WorkflowStep = {
  kind: 'cut' | 'split' | 'caption' | 'speed' | 'volume' | 'fade' | 'motion' | 'zoom'
  start: number
  end?: number
  clock?: 'output' | 'source'
  value?: number
  text?: string
}

export type WorkflowRender = {
  file: string
  template: string
  height: 720 | 1080 | 2160
  codec: 'h264' | 'hevc'
}

export type FolderWorkflow = {
  folder: string
  destination: string
  steps: WorkflowStep[]
  renders: WorkflowRender[]
  project: string
  fps: number
  ratio: Project['ratio']
}

export const stepLimits: Partial<Record<WorkflowStep['kind'], [number, number]>> = {
  speed: [0.25, 4],
  volume: [0, 1],
  motion: [1, 1.5],
  zoom: [1, 3],
}
export const maxWorkflowRenders = 20
export function newWorkflow(): FolderWorkflow {
  return {
    folder: '',
    destination: '',
    steps: [],
    project: '{index}-{name}.cutflow',
    renders: ['youtube', 'shorts'].map((template) => ({
      template,
      file: '{index}-{name}-' + template + '.mp4',
      height: 720,
      codec: 'h264',
    })),
    fps: 30,
    ratio: 'original',
  }
}

// Opening a manifest in a graphical editor must not silently discard options
// or leave executable tasks outside the visible list of edits.
export function workflowRecord(value: unknown, label: string, keys: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw Error(label + ' 应为 JSON 对象')
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw Error(label + ' 不支持字段 ' + key)
  return value as Record<string, unknown>
}

function pattern(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw Error('请填写' + label)
  if (/[{}]/.test(value.replace(/\{(?:name|index)\}/g, '')))
    throw Error(label + '只支持 {index} 和 {name} 占位符')
}

// Use portable leaf names even for workflows saved on a Mac. The chosen
// directory is never a part of the filename the user can edit in a row.
function outputName(value: unknown, ext: '.mp4' | '.cutflow', label: string): asserts value is string {
  pattern(value, label)
  if (!value.toLowerCase().endsWith(ext) || value.length === ext.length)
    throw Error(label + '需要包含文件名和 ' + ext + ' 后缀')
  const stem = value.slice(0, -ext.length)
  if (
    !stem.trim() ||
    /^[. ]+$/.test(stem) ||
    value !== value.trim() ||
    /[\\/:*?"<>|\p{Cc}\p{Bidi_Control}]/u.test(value) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(stem)
  )
    throw Error(label + '应为有效文件名，不能包含目录、特殊字符或设备名')
}

function directory(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) throw Error('请选择' + label + '文件夹')
  const windows = !value.startsWith('/')
  if (
    !/^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(value) ||
    /[{}\p{Cc}\p{Bidi_Control}]/u.test(value) ||
    (windows ? /[:*?"<>|]/.test(value.replace(/^[a-z]:/i, '')) : value.includes('\\')) ||
    /(?:^|[\\/])\.{1,2}(?:$|[\\/])/.test(value)
  )
    throw Error(label + '文件夹需要完整路径且不能包含占位符')
}

const kinds = ['cut', 'split', 'caption', 'fade', ...Object.keys(stepLimits)]
function checkStep(step: unknown, i: number) {
  const label = '第 ' + (i + 1) + ' 步'
  const kind = (step as WorkflowStep | null)?.kind
  if (!kind || !kinds.includes(kind)) throw Error(label + '的剪辑类型不支持，请用 CLI 处理')
  const limits = stepLimits[kind]
  const row = workflowRecord(step, label, [
    'kind',
    'clock',
    'start',
    'end',
    ...(limits ? ['value'] : kind === 'caption' ? ['text'] : []),
  ])
  if (row.clock !== undefined && row.clock !== 'source' && row.clock !== 'output')
    throw Error(label + '请选择原片或成片时间')
  const { start, end, value } = row
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) throw Error(label + '开始时间无效')
  if (kind === 'split') {
    if (start === 0 || (end !== undefined && end !== start)) throw Error(label + '请在视频内部指定单个分割点')
  } else if (typeof end !== 'number' || !Number.isFinite(end) || end - start <= 1e-8)
    throw Error(label + '结束时间必须晚于开始时间')
  if (
    limits &&
    (typeof value !== 'number' || !Number.isFinite(value) || value < limits[0] || value > limits[1])
  )
    throw Error(
      label +
        (kind === 'volume'
          ? '原声音量应在 0% 至 100% 之间'
          : '数值应在 ' + limits[0] + ' 至 ' + limits[1] + ' 之间'),
    )
  if (kind === 'caption') pattern(row.text, label + '字幕内容')
}

export function validateWorkflow(value: unknown): asserts value is FolderWorkflow {
  const row = workflowRecord(value, '文件夹工作流', [
    'folder',
    'destination',
    'steps',
    'renders',
    'project',
    'fps',
    'ratio',
  ])
  directory(row.folder, '素材')
  directory(row.destination, '输出')
  if (row.folder.startsWith('/') !== row.destination.startsWith('/'))
    throw Error('素材和输出文件夹的路径格式不一致')
  if (typeof row.fps !== 'number' || !isFrameRate(row.fps)) throw Error('工作流帧率无效')
  if (typeof row.ratio !== 'string' || !['original', '16:9', '9:16', '1:1'].includes(row.ratio))
    throw Error('工作流画幅无效')
  if (!Array.isArray(row.steps)) throw Error('工作流步骤应为数组')
  for (const [i, step] of row.steps.entries()) checkStep(step, i)
  if (row.project !== '') outputName(row.project, '.cutflow', '工程文件名')
  if (!Array.isArray(row.renders) || !row.renders.length || row.renders.length > maxWorkflowRenders)
    throw Error('请设置 1 至 ' + maxWorkflowRenders + ' 个视频输出')
  const seen = new Set<string>()
  for (const [i, render] of row.renders.entries()) {
    const label = '输出 ' + (i + 1)
    const { file, template, height, codec } = workflowRecord(render, label, [
      'file',
      'template',
      'height',
      'codec',
    ])
    outputName(file, '.mp4', label + ' 文件名')
    const key = file.normalize('NFC').toLowerCase()
    if (seen.has(key)) throw Error('输出文件名重复 · ' + file)
    seen.add(key)
    if (typeof template !== 'string' || !Object.hasOwn(templates, template))
      throw Error(label + ' 导出模板无效')
    if (height !== 720 && height !== 1080 && height !== 2160) throw Error(label + ' 分辨率无效')
    if (codec !== 'h264' && codec !== 'hevc') throw Error(label + ' 视频编码无效')
  }
}
