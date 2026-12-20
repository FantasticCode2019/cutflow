import {
  makeProposal,
  openProposal,
  previewProposal,
  ProposalConflict,
  type Proposal,
} from '../core/proposal'
import { checkSources } from '../desktop/projectMedia'
import { maxFileBytes } from '../desktop/projectStore'
import { bundledStickers } from './stickerAssets'
import { assist } from './assistant'
import { CliError, fileName, fresh, invalid, readJson, stamp } from './io'
import { save, updated, type Session } from './projects'
import type { Execution } from './run'

export function selection(input: string | undefined, length: number) {
  if (input === undefined) return new Set(Array.from({ length }, (_, i) => i + 1))
  const selected = new Set<number>()
  for (const part of input.split(',')) {
    const match = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(part.trim())
    if (!match) invalid('--select 请使用从 1 开始的步骤编号，例如 1,3,5-7')
    const first = Number(match[1]),
      last = Number(match[2] ?? first)
    if (last > length || last < first) invalid('--select 步骤范围无效')
    for (let i = first; i <= last; i++) {
      if (selected.has(i)) invalid('--select 步骤编号重复')
      selected.add(i)
    }
  }
  return selected
}

function origin(doc: Session) {
  if (!doc.source || !doc.version) invalid('提案需要已保存的 .cutflow 工程')
  return { file: fileName(doc.source, '.cutflow'), version: doc.version }
}
async function verify(doc: Session, signal: AbortSignal) {
  if (!doc.source || !doc.version || (await stamp(doc.source)) !== doc.version)
    throw new CliError('CONFLICT', '工程版本已变化，请重新读取后再试', 3)
  await checkSources(doc.project, true, signal)
}

interface Options {
  select?: string
  digest?: string
  apply: boolean
  output?: string
}
async function review(doc: Session, file: string, value: unknown, options: Options, ctx: Execution) {
  const { signal, out } = ctx
  const { project: p } = doc
  const { task, digest, steps, revision, added } = await openProposal(
    p,
    value,
    origin(doc),
    options.digest,
    bundledStickers(signal),
  ).catch((e) => {
    if (e instanceof ProposalConflict) throw new CliError('CONFLICT', e.message, 3)
    throw e
  })
  const selected = selection(options.select, steps.length)
  const { next, before, after } = previewProposal(p, steps, selected, added)
  await verify(doc, signal)
  const report = {
    proposal: file,
    task,
    digest,
    baseRevision: revision,
    before,
    after,
    steps: steps.map((step, i) => ({
      index: i + 1,
      selected: selected.has(i + 1),
      ...step,
      ...(step.kind === 'operation' && step.op.layer?.sticker
        ? { sticker: [...p.assets, ...added].find((a) => a.id === step.op.assetId)?.name }
        : {}),
    })),
  }
  if (!options.apply) return { ...report, revision, applied: false }
  const changed = updated(doc, next, 'CLI · 采纳剪辑提案')
  const project = await save(changed, options.output ?? doc.source!, out, signal)
  return { ...report, revision: changed.project.revision, applied: true, project }
}

export async function propose(
  doc: Session,
  task: Proposal['task'],
  input: Record<string, unknown>,
  path: string,
  ctx: Execution,
) {
  const source = origin(doc)
  const file = fileName(path, '.json')
  await fresh(file)
  const next = await assist(doc.project, task, input, ctx.signal, ctx.remote, ctx.progress)
  const proposal = await makeProposal(doc.project, next, task, source)
  const data = JSON.stringify(proposal, null, 2)
  if (Buffer.byteLength(data) > maxFileBytes) invalid('提案文件超过 16 MB，请分段处理')
  const result = await review(doc, file, proposal, { apply: false }, ctx)
  await ctx.out.write(file, data)
  return result
}

export async function reviewProposal(doc: Session, path: string, options: Options, ctx: Execution) {
  if (options.output !== undefined) {
    if (!options.apply) invalid('写入工程需要 --apply')
    await fresh(fileName(options.output, '.cutflow'))
  }
  if (options.digest !== undefined && !/^[0-9a-f]{64}$/.test(options.digest))
    invalid('--digest 需要 64 位小写十六进制摘要')
  const file = fileName(path, '.json')
  return review(doc, file, await readJson(file, ctx.signal, true), options, ctx)
}
