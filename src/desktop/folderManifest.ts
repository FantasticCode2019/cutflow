import { posix, win32 } from 'node:path'
import { blank } from '../core/document'
import { defaultEncoding } from '../core/encoding'
import {
  type FolderWorkflow,
  type WorkflowStep,
  type WorkflowRender,
  validateWorkflow,
  workflowRecord,
} from '../core/folderWorkflow'

type FolderTemplate = {
  name: string
  inputs: string[]
  fps: number
  ratio: FolderWorkflow['ratio']
  steps?: WorkflowStep[]
  project?: string
  renders: WorkflowRender[]
}

const windowsPath = (value: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(value)

export function workflowManifest(draft: FolderWorkflow): { folder: string; template: FolderTemplate } {
  validateWorkflow(draft)
  const { folder, destination, steps, project, fps, ratio, renders } = draft
  const path = windowsPath(destination) ? win32 : posix
  const output = (file: string) => path.join(destination, file)
  return {
    folder,
    template: {
      name: '{name}',
      inputs: ['{file}'],
      fps,
      ratio,
      ...(steps.length && { steps: steps.map((step) => ({ ...step })) }),
      ...(project && { project: output(project) }),
      renders: renders.map((render) => ({ ...render, file: output(render.file) })),
    },
  }
}

function pathText(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw Error('请指定有效的' + label)
  return value
}

// Relative paths in a CLI workflow are relative to the manifest directory.
// Keep all outputs under one static folder, including on a different drive.
export function parseWorkflow(raw: unknown, base: string): FolderWorkflow {
  const spec = workflowRecord(raw, '工作流', ['folder', 'template'])
  const template = workflowRecord(spec.template, '工作流模板', [
    'inputs',
    'name',
    'fps',
    'ratio',
    'tasks',
    'steps',
    'project',
    'renders',
    'output',
    'export',
  ])
  if (!Array.isArray(template.inputs) || template.inputs.length !== 1 || template.inputs[0] !== '{file}')
    throw Error('桌面工作流仅支持每项输入一条原片，请使用 ["{file}"]')
  if (template.name !== undefined && template.name !== '{name}')
    throw Error('桌面工作流仅支持以 {name} 命名工程')
  const source = pathText(spec.folder, '素材文件夹')
  const native = windowsPath(base) ? win32 : posix
  // An absolute workflow copied from another platform can still be opened
  // for rebinding. Never resolve a relative path against a foreign drive.
  const path = windowsPath(source) ? win32 : /^\/(?!\/)/.test(source) ? posix : native
  function resolveDir(dir: string) {
    // Check tokens before resolving "..". A token may itself contain a
    // separator or refer to a file outside this directory.
    if (/[{}]/.test(dir)) throw Error('文件夹路径不能使用占位符')
    if (
      (path !== native && !path.isAbsolute(dir)) ||
      (path === posix && (/\\/.test(dir) || /^[a-z]:/i.test(dir))) ||
      (path === win32 && (/^[a-z]:(?![\\/])/i.test(dir) || /^[\\/](?![\\/])/.test(dir)))
    )
      throw Error('文件夹路径与工作流所在系统不兼容')
    return path.resolve(base, dir)
  }
  const folder = resolveDir(source)
  let destination: string | undefined
  function leaf(value: unknown, label: string) {
    const full = pathText(value, label)
    if (/[\\/]$/.test(full)) throw Error(label + '需要完整文件名')
    const directory = resolveDir(path.dirname(full))
    if (destination !== undefined && destination !== directory) throw Error('所有文件应使用同一输出文件夹')
    destination = directory
    return path.basename(full)
  }

  // The CLI executes task edits before final steps. Flatten only this fully
  // editable subset. A voice, provider or assistant step must never be lost.
  const steps: unknown[] = []
  function append(list: unknown) {
    if (!Array.isArray(list) || !list.length) throw Error('steps 需要非空剪辑步骤数组')
    for (const step of list) steps.push(step)
  }
  if (template.tasks !== undefined) {
    if (!Array.isArray(template.tasks) || template.tasks.length > 50)
      throw Error('tasks 应为最多 50 项的数组')
    for (const rawTask of template.tasks) {
      if (rawTask?.task !== 'edit') throw Error('仅支持 edit 类型的剪辑任务，请用 CLI 处理其他任务')
      const task = workflowRecord(rawTask, '工作流任务', ['task', 'steps'])
      append(task.steps)
    }
  }
  if (template.steps !== undefined) append(template.steps)
  const project = template.project === undefined ? '' : leaf(template.project, '工程文件名')
  const renders: unknown[] = []
  const options = ['template', 'height', 'codec']
  function add(file: unknown, fields: Record<string, unknown>) {
    renders.push({
      template: 'current',
      height: 1080,
      codec: defaultEncoding.codec,
      ...fields,
      file: leaf(file, '输出文件名'),
    })
  }
  if (template.output !== undefined)
    add(
      template.output,
      template.export === undefined ? {} : workflowRecord(template.export, '导出设置', options),
    )
  else if (template.export !== undefined) throw Error('export 需要同时指定 output')
  if (template.renders !== undefined) {
    if (!Array.isArray(template.renders) || !template.renders.length) throw Error('renders 需要非空输出数组')
    for (const row of template.renders) {
      const { file, ...fields } = workflowRecord(row, '视频输出', ['file', ...options])
      add(file, fields)
    }
  }
  if (!renders.length) throw Error('桌面工作流至少需要一个视频输出')
  const draft = {
    folder,
    destination,
    project,
    steps,
    renders,
    fps: template.fps === undefined ? defaultEncoding.fps : template.fps,
    ratio: template.ratio === undefined ? blank().ratio : template.ratio,
  }
  validateWorkflow(draft)
  return { ...draft, steps: draft.steps.map((step) => ({ ...step })) }
}
