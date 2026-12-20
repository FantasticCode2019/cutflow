import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { cancelJob, jobStatus } from '../desktop/automation'
import { assist } from './assistant'
import { submit } from './jobs'
import { editProject } from './edit'
import { inspectMovies } from './inspection'
import { preflight, renderSettings } from './delivery'
import { create, addInputs, describe, load, save, updated, type Session } from './projects'
import { fileName, invalid, object, Outputs, text } from './io'
import { parameterCatalog, parameterSections, stepKinds } from './parameterCatalog'
import { Workspace } from './workspace'
import type { Args } from './args'
import type { Project } from '../core/types'

const movieOptions = {
  type: 'object',
  additionalProperties: false,
  properties: {
    codec: { enum: ['h264', 'hevc'] },
    height: { enum: [720, 1080, 2160] },
    quality: { enum: ['high', 'standard', 'compact'] },
    fps: { type: 'number' },
    bitrate: { type: 'number' },
    hardware: { type: 'boolean' },
    template: { type: 'string' },
    start: { type: 'number' },
    end: { type: 'number' },
  },
}
const project = { type: 'string', description: '工作目录下的相对路径，扩展名 .cutflow' }
const revision = { type: 'integer', minimum: 0, description: '刚读取的工程版本' }
const destination = { type: 'string', description: '新文件的相对路径，不能覆盖已有文件' }
const steps = {
  type: 'array',
  minItems: 1,
  maxItems: 100,
  items: { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: stepKinds } } },
  description:
    '先用 cutflow_schema 查询 section="step" 和对应的 name。按数组顺序执行，默认原片秒数，可加 clock="output"。中文指令可用 kind="command" 和 text。',
}
function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) {
  return {
    name,
    description,
    inputSchema: { type: 'object', additionalProperties: false, properties, required },
  }
}
function summary(p: Project) {
  const { assets, ...data } = describe(p)
  // A rolling edit on a continuous recording can move only the source
  // boundary, leaving the operation list, sequence and duration unchanged.
  return {
    ...data,
    assets: assets.map(({ path, ...a }) => a),
    ranges: p.ranges?.map(({ in: start, out }) => ({ in: start, out })),
  }
}
type Draft = { doc: Session; next: Project; source: string }
export async function mcpTools(a: Args) {
  const workspace = await Workspace.open(a.required('root'))
  const drafts = new Map<string, Draft>()
  const ownJobs = new Set<string>()
  const tools = [
    tool(
      'cutflow_schema',
      '查询本地参数。空参数列出目录，指定 section 列出该类条目，再加 name 获取字段规则和示例。无需工程或写权限。',
      {
        section: { type: 'string', enum: parameterSections },
        name: { type: 'string', minLength: 1, description: '与 section 一起使用，例如 step 下的 overlay' },
      },
      [],
    ),
    tool(
      'cutflow_info',
      '读取工程摘要、素材编号、时长与轨道锁。可用 detail 查询剪辑指令和片段。',
      { project, detail: { type: 'boolean' } },
      ['project'],
    ),
    tool(
      'cutflow_preflight',
      '只读检查指定导出设置下的选区、素材、字幕与遮挡。请查看 canExport 及 issues。',
      { project, revision, options: movieOptions },
      ['project', 'revision'],
    ),
    tool('cutflow_inspect', '在本机检查工作目录中的 MP4 成片，报告黑场、冻结、长静音和采样峰值的时间码。', {
      file: { type: 'string', description: '工作区内 MP4 文件的相对路径' },
    }),
    tool('cutflow_preview', '预演剪辑并返回变更和临时提案编号，不写入工程。', { project, revision, steps }),
  ]
  if (a.flag('allow-remote'))
    tools.push(
      tool('cutflow_plan', '请求配置的剪辑模型生成提案。会发送指令和时间线，可能计费。用户同意后再调用。', {
        project,
        revision,
        prompt: { type: 'string' },
        confirmRemote: { type: 'boolean', const: true },
      }),
    )
  if (a.flag('allow-write'))
    tools.push(
      tool('cutflow_create', '按顺序导入工作区内的素材，创建新工程。', {
        inputs: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
        destination,
      }),
      tool('cutflow_apply', '用户审阅后，将本会话的临时提案另存为新工程。', {
        proposal: { type: 'string' },
        destination,
      }),
    )
  if (a.flag('allow-export'))
    tools.push(
      tool(
        'cutflow_export',
        '将已保存的工程在后台导出为新 MP4，返回任务编号。',
        { project, revision, destination, options: movieOptions },
        ['project', 'revision', 'destination'],
      ),
      tool('cutflow_job_status', '查询本会话提交的导出任务。', { id: { type: 'string' } }),
      tool('cutflow_job_cancel', '请求取消本会话提交的导出任务。', { id: { type: 'string' } }),
    )
  async function invoke(name: string, args: unknown, signal: AbortSignal) {
    const def = tools.find((t) => t.name === name)
    if (!def) invalid('工具不存在或未获启动授权')
    const input = object(args, name, Object.keys(def.inputSchema.properties))
    for (const key of def.inputSchema.required)
      if (!Object.hasOwn(input, key)) invalid('缺少参数 ' + key, key)
    if (name === 'cutflow_schema') return parameterCatalog(input.section, input.name)
    if (name === 'cutflow_inspect') {
      const file = fileName(await workspace.input(input.file), '.mp4')
      const { thresholds, reports } = await inspectMovies([{ file }], signal, () => {})
      const { file: _, ...report } = reports[0]
      return { file: input.file, thresholds, ...report }
    }
    if (name === 'cutflow_job_status' || name === 'cutflow_job_cancel') {
      const id = text(input.id, 'id')
      if (!ownJobs.has(id)) invalid('未知任务')
      const { status, stage, progress, completed } = await (name === 'cutflow_job_status'
        ? jobStatus(id)
        : cancelJob(id))
      return { id, status, stage, progress, completed }
    }
    if (name === 'cutflow_create' || name === 'cutflow_apply') {
      const path = fileName(await workspace.output(input.destination), '.cutflow')
      let session: Session
      if (name === 'cutflow_create') {
        if (!Array.isArray(input.inputs) || !input.inputs.length || input.inputs.length > 100)
          invalid('请提供 1 至 100 份素材')
        const files = await Promise.all(input.inputs.map((v) => workspace.input(v)))
        session = create(basename(path, '.cutflow'))
        session.project = {
          ...(await addInputs(session.project, files, workspace.root, signal)),
          revision: 1,
        }
      } else {
        const draft = drafts.get(text(input.proposal, 'proposal'))
        if (!draft) invalid('提案已过期或不属于当前会话')
        const original = await workspace.input(draft.source)
        const current = await load(original, signal, draft.doc.project.revision, workspace)
        if (original !== draft.doc.source || current.version !== draft.doc.version)
          invalid('原工程已修改，请重新预演')
        session = updated(current, draft.next, 'MCP · 采纳提案')
      }
      const out = new Outputs(signal)
      try {
        await save(session, path, out, signal)
        await out.commit()
        if (name === 'cutflow_apply') drafts.delete(String(input.proposal))
        return { project: input.destination, ...summary(session.project) }
      } finally {
        await out.clean()
      }
    }
    if (name !== 'cutflow_info' && (!Number.isSafeInteger(input.revision) || Number(input.revision) < 0))
      invalid('请传入正确的工程版本', 'revision')
    if (
      name === 'cutflow_preview' &&
      (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > 100)
    )
      invalid('一次可预演 1 至 100 步', 'steps')
    const source = text(input.project, 'project')
    const path = fileName(await workspace.input(source), '.cutflow')
    const doc = await load(path, signal, input.revision as number | undefined, workspace)
    const p = doc.project
    if (name === 'cutflow_info') {
      if (input.detail !== undefined && typeof input.detail !== 'boolean') invalid('detail 参数无效')
      if (!input.detail) return summary(p)
      const timeline = describe(p, true).timeline!
      return { ...summary(p), steps: p.operations, segments: timeline.clips }
    }
    if (name === 'cutflow_preflight')
      return preflight(p, object(input.options ?? {}, 'options', Object.keys(movieOptions.properties)))
    if (name === 'cutflow_export') {
      const output = fileName(await workspace.output(input.destination), '.mp4')
      const options = object(input.options ?? {}, 'options', Object.keys(movieOptions.properties))
      renderSettings(p, options)
      if (ownJobs.size >= 100) invalid('本次会话任务数已达上限')
      signal.throwIfAborted()
      const job = await submit(
        {
          base: workspace.root,
          workflow: false,
          items: [{ source: path, output, export: options }],
          scope: { root: workspace.root, version: doc.version! },
        },
        { flag: () => false, optional: () => undefined },
        basename(output),
      )
      ownJobs.add(job.id)
      return { id: job.id, status: job.status, destination: input.destination }
    }
    let next: Project
    if (name === 'cutflow_plan') {
      if (input.confirmRemote !== true) invalid('未批准远程模型请求')
      next = await assist(p, 'plan', { prompt: input.prompt }, signal, true, () => {})
      // A saved MCP document must reopen within the granted workspace.
      if (next.assets.length !== p.assets.length) await workspace.media(next.assets.map((a) => a.path))
    } else next = editProject(p, input.steps)
    const proposal = randomUUID()
    const previous = new Map(p.operations.map((op) => [op.id, op]))
    const before = summary(p)
    const after = summary(next)
    const changes = next.operations.filter((o) => JSON.stringify(previous.get(o.id)) !== JSON.stringify(o))
    const kept = new Set(next.operations.map((o) => o.id))
    const removed = p.operations.filter((o) => !kept.has(o.id)).map((o) => o.id)
    if (drafts.size >= 8) drafts.delete(drafts.keys().next().value!)
    drafts.set(proposal, { doc, next, source })
    return { proposal, before, after, changes, removed, canSave: a.flag('allow-write') }
  }
  return { tools, invoke }
}
