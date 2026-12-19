import { finishingOps, soundtrackAssets } from './finishing'
import { effectOptions } from './effects'
import { compile, outputSpan } from './timeline'
import type { Operation, Project, Timeline } from './types'

type Tag = NonNullable<Operation['autoPlan']>
const epsilon = 1e-8
const names = {
  music: '配乐',
  motion: '推镜',
  fade: '过黑转场',
  overlay: '补充画面',
  duck: '配乐闪避',
  transition: '交叠转场',
}

function kindOf(op: Operation): Tag['kind'] | undefined {
  if (op.layer || op.detached) return
  if (op.kind === 'music' || op.kind === 'motion' || op.kind === 'fade' || op.kind === 'overlay')
    return op.kind
  if (op.kind === 'effect' && (op.effect === 'duck' || op.effect === 'transition')) return op.effect
}

export function markPlan(ops: Operation[], id: string): Operation[] {
  if (!id.trim() || id.length > 128) throw Error('自动剪辑计划编号无效')
  return ops.map((op) => {
    const kind = kindOf(op)
    return kind && op.status === 'pending' && !op.autoPlan ? { ...op, autoPlan: { id, kind } } : op
  })
}

const apply = (op: Operation): Operation => (op.status === 'pending' ? { ...op, status: 'applied' } : op)
const disable = (op: Operation): Operation => ({ ...op, status: 'disabled' })

function picture(p: Project) {
  const t = compile(p)
  if (!t.duration) throw Error('待执行的剪辑没有保留画面，请先调整删除范围')
  return t
}

function retime(op: Operation, start: number, end: number): Operation {
  return Math.abs(op.start - start) < epsilon && Math.abs(op.end - end) < epsilon ? op : { ...op, start, end }
}

function dependent(p: Project, t: Timeline, index: number, op: Operation, messages: string[]) {
  const { kind } = op.autoPlan!
  const skip = (reason: string) => {
    messages.push(reason + '，已跳过' + names[kind])
    return disable(op)
  }
  const start = t.clips[0].sourceStart,
    end = t.clips.at(-1)!.sourceEnd
  const next = retime(op, start, end)
  if (kind === 'music') {
    // The user may already have replaced the suggested song via correctPlan.
    if (!soundtrackAssets(p).some((a) => a.id === op.assetId)) return skip('原配乐不可用')
    if (
      p.operations.some(
        (o) =>
          kindOf(o) === 'music' &&
          o.status !== 'disabled' &&
          outputSpan(t, o.start, o.end).duration > epsilon,
      )
    )
      throw Error('自动配乐与现有配乐冲突，请先停用其中一条，避免重复混音')
    return next
  }
  if (kind === 'duck') {
    if (!t.music.some((m) => !m.detached && m.volume > 0)) return skip('没有可用的背景音乐')
    if (t.effects?.some((o) => o.effect === 'duck')) throw Error('已有配乐闪避，请先停用重复的闪避指令')
    return next
  }

  // A duration parameter is not a time selection. Never expand an explicitly
  // scoped transition to the whole movie when its joins disappear.
  const scoped = op.prompt && /秒/.test(effectOptions(op.prompt, 'transition').scope)
  const candidate = scoped ? op : next
  const trial = p.operations.slice()
  trial.splice(index, 0, apply(candidate))
  const result = picture({ ...p, operations: trial })
  if (!result.transitions?.some((x) => x.id === op.id)) return skip('范围内没有可交叠的切点')
  const joins = new Set(result.transitions.filter((x) => x.id === op.id).map((x) => x.index))
  if (t.transitions?.some((x) => joins.has(x.index)))
    throw Error('自动交叠转场会覆盖已有转场，请先调整转场范围')
  return candidate
}

const sameSlot = (a: Operation, b: Operation) =>
  a.kind === 'overlay' ? a.assetId === b.assetId : a.start < b.end - epsilon && b.start < a.end - epsilon

function placements(
  p: Project,
  t: Timeline,
  old: Operation[],
  tag: Tag,
  restricted: boolean,
  ids: Set<string>,
  messages: string[],
) {
  const { kind } = tag
  if (kind !== 'fade' && kind !== 'motion' && kind !== 'overlay') throw Error('无法识别自动剪辑步骤')
  let plans: Operation[]
  try {
    // A later auto plan must not claim the first plan's exact slot. Manual
    // placements, even pending ones, are deliberately reserved by finishingOps.
    const operations = p.operations.filter((op) => op.status !== 'pending' || op.autoPlan?.kind !== kind)
    const prompt = old[0].prompt ?? ''
    const fixed = new Set(
      operations.filter(
        (op) =>
          kind === 'overlay' &&
          op.status === 'applied' &&
          op.autoPlan?.kind === kind &&
          op.autoPlan.id === tag.id,
      ),
    )
    // B-roll placement depends on the number of available shots. If part
    // of this group already ran, keep its slots in the distribution unless
    // the updated picture would move an already-applied shot.
    plans = finishingOps({ ...p, operations: operations.filter((op) => !fixed.has(op)) }, t, kind, prompt)
    if (fixed.size) {
      const matches = (op: Operation, plan: Operation) =>
        op.assetId === plan.assetId && retime(op, plan.start, plan.end) === op
      if ([...fixed].every((op) => plans.some((plan) => matches(op, plan)))) {
        const used = new Set([...fixed].map((op) => op.assetId))
        plans = plans.filter((op) => !used.has(op.assetId))
      } else plans = finishingOps({ ...p, operations }, t, kind, prompt)
    }
  } catch (error) {
    // A restored pause may remove the last join. Suppress only unmet
    // prerequisites, never malformed operations or compiler conflicts.
    if (
      !(error instanceof Error) ||
      !/^(没有适合添加转场|请保留至少一秒|请先导入尚未用于主轨|当前时间线没有足够的空位)/.test(error.message)
    )
      throw error
    messages.push('已跳过' + names[kind] + '。' + error.message)
    return old.map(disable)
  }
  // A merged shot may already cover a sibling retired by the previous
  // replan. Only veto slots that are not already owned by the live group.
  const vetoes = p.operations.filter(
    (op) =>
      op.status === 'disabled' &&
      op.autoPlan?.id === tag.id &&
      op.autoPlan.kind === kind &&
      !old.some((item) => sameSlot(op, item)),
  )
  if (vetoes.length) plans = plans.filter((plan) => !vetoes.some((o) => sameSlot(plan, o)))

  // Bind exact matches before assigning the remaining IDs. A new earlier cut
  // must not steal the conversation link of an unchanged later transition.
  const key = (op: Operation) => (kind === 'overlay' ? op.assetId : op.start + '/' + op.end)
  const bySlot = new Map(old.map((op) => [key(op), op]))
  const assigned = new Map<Operation, Operation>()
  const extra: Operation[] = []
  for (const plan of plans) {
    const match = bySlot.get(key(plan))
    if (match && !assigned.has(match)) assigned.set(match, plan)
    else extra.push(plan)
  }
  const spare = old.filter((op) => !assigned.has(op))
  const unmatched: Operation[] = []
  for (const plan of extra) {
    const index = spare.findIndex((op) => sameSlot(plan, op))
    if (index >= 0) assigned.set(spare.splice(index, 1)[0], plan)
    else if (!restricted) unmatched.push(plan)
  }
  const additions: Operation[] = []
  let serial = 0
  for (const plan of unmatched) {
    const match = spare.shift()
    if (match) assigned.set(match, plan)
    else {
      // finishingOps creates UUIDs for new commands. A replan of the same
      // snapshot must produce the same IDs, including for newly added joins.
      let id: string
      do id = tag.id.slice(0, 96) + '/' + kind + '/' + ++serial
      while (ids.has(id))
      ids.add(id)
      additions.push({ ...plan, id, autoPlan: tag })
    }
  }
  if (spare.length) messages.push('已跳过 ' + spare.length + ' 项不再适用的' + names[kind])
  return old
    .map((op) => {
      const plan = assigned.get(op)
      if (!plan) return disable(op)
      if (op.assetId !== plan.assetId) return { ...plan, id: op.id, autoPlan: tag }
      return retime(op, plan.start, plan.end)
    })
    .concat(additions)
}

export function replan(
  p: Project,
  inspect?: (op: Operation) => void,
): { operations: Operation[]; changed: number; messages: string[] } {
  const operations: Operation[] = [],
    simulated: Operation[] = [],
    messages: string[] = []
  let changed = 0
  const byId = new Map(p.operations.map((op) => [op.id, op]))
  const ids = new Set(byId.keys())
  for (const turn of p.assistant?.turns ?? []) for (const id of turn.ids) ids.add(id)
  for (let i = 0; i < p.operations.length;) {
    const op = p.operations[i]
    if (op.status === 'pending') inspect?.(op)
    const tag = op.autoPlan
    if (op.status !== 'pending' || !tag) {
      operations.push(op)
      simulated.push(apply(op))
      i++
      continue
    }
    if (kindOf(op) !== tag.kind) throw Error('自动剪辑步骤与指令类型不符')
    const multiple = tag.kind === 'fade' || tag.kind === 'motion' || tag.kind === 'overlay'
    let end = i + 1
    while (multiple && end < p.operations.length) {
      const other = p.operations[end]
      if (other.status !== 'pending' || other.autoPlan?.id !== tag.id || other.autoPlan.kind !== tag.kind)
        break
      if (kindOf(other) !== tag.kind) throw Error('自动剪辑步骤与指令类型不符')
      end++
    }
    // Preserve priority, including already-applied edits later in the list.
    // Future pending edits reserve space but cannot create cuts or supply music.
    const stage = { ...p, operations: simulated.concat(p.operations.slice(end)) }
    const t = picture(stage)
    const old = p.operations.slice(i, end)
    const turn = p.assistant?.turns.find((v) => v.id === tag.id)
    const restricted =
      !!turn?.ids.some((id) => {
        const item = byId.get(id)
        return !item || (kindOf(item) === tag.kind && !item.autoPlan)
      }) ||
      stage.operations.some(
        (o) => o.autoPlan?.kind === tag.kind && (o.autoPlan.id !== tag.id || o.status === 'pending'),
      )
    const next = multiple
      ? placements(stage, t, old, tag, restricted, ids, messages)
      : [dependent(stage, t, simulated.length, op, messages)]
    next.forEach((item, j) => {
      if (item !== old[j]) changed++
      operations.push(item)
      simulated.push(apply(item))
    })
    i = end
  }
  if (p.operations.some((op) => op.status === 'pending')) picture({ ...p, operations: simulated })
  return { operations, changed, messages }
}
