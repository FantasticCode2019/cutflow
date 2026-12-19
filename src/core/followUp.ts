import { normalizeCommand } from './commands'
import { checkAppliedEffects, definition, effectOptions } from './effects'
import { compile, outputSpan, toSource, validateAll } from './timeline'
import type { Operation, Project, Timeline } from './types'

// A named property can narrow a batch to one target. Never infer which of
// several instructions the user meant solely from a compatible unit.
type Subject = [name: RegExp, kinds: string[], field?: string]
const subjects: Subject[] = [
  [/^(音量|声音)$/, ['volume', 'music', 'detached']],
  [/^(原声|原音)(的?音量)?$/, ['volume']],
  [/^(背景音乐|配乐|音乐|bgm)(的?音量)?$/, ['music']],
  [/^分离音频(的?音量)?$/, ['detached']],
  [/^(速度|倍速|播放速度)$/, ['speed']],
  [/^(画面)?(缩放|放大)(倍数)?$/, ['zoom']],
  [/^(推镜|动态推近)(倍数)?$/, ['motion']],
  [/^字幕$/, ['caption', 'subtitle']],
  [/^字幕的?(内容|文字)$/, ['caption', 'subtitle'], '文字'],
  [/^动画字幕$/, ['subtitle']],
  [/^动画字幕的?(内容|文字)$/, ['subtitle'], '文字'],
  [/^字幕的?时长$/, ['caption', 'subtitle'], '时长'],
  [/^动画字幕的?时长$/, ['subtitle'], '时长'],
  [/^(时长|持续时间)$/, ['transition', 'fade', 'caption', 'subtitle'], '时长'],
  [/^转场(的?时长)?$/, ['transition', 'fade'], '时长'],
  [/^交叠转场(的?时长)?$/, ['transition'], '时长'],
  [/^过黑转场(的?时长)?$/, ['fade'], '时长'],
  [/^马赛克的?(区域)?宽度$/, ['mosaic'], '宽度'],
  [/^马赛克的?(区域)?高度$/, ['mosaic'], '高度'],
  [/^(区域)?宽度$/, ['mosaic', 'blur', 'pip', 'key'], '宽度'],
  [/^(区域)?高度$/, ['mosaic', 'blur'], '高度'],
  [/^(马赛克的?)?像素块(大小)?$/, ['mosaic'], '像素块'],
  [/^(局部)?模糊强度$/, ['blur'], '强度'],
  [/^音频降噪(量|强度)?$/, ['noise'], '强度'],
  [/^视频降噪(强度)?$/, ['denoise'], '强度'],
  [/^强度$/, ['noise', 'denoise', 'blur'], '强度'],
  [/^(人声)?增益$/, ['voice'], '增益'],
]

const unsupported = () => Error('未能明确识别这次修改，请只指定一项参数和对应单位，字幕文字请加引号')
const group =
  /^(取消|停用|撤销|恢复|启用)(刚才|刚刚|上一条|上一个|上一轮|上一次|它)的?(操作|指令|修改|剪辑)?$/
const reference = /^(?:刚才|刚刚|上一条|上一个|上一轮|上一次|它)的?(?:操作|指令)?/

function request(command: string) {
  const s = command.replace(/^(?:请帮我|请|帮我)?(?:把|将)?/, '')
  const toggle = s.match(group)
  if (toggle) return { status: /恢复|启用/.test(toggle[1]) ? 'applied' : 'disabled' } as const
  if (/^(取消|停用|撤销|恢复|启用)(上一条|上一个|上一轮|上一次|它|刚才的操作|刚刚的操作)/.test(s))
    throw unsupported()

  // Leave ordinary scoped edits, music replacements and ordinal silence
  // corrections to the existing command handlers.
  if (
    /^(?:背景音乐|音乐|配乐)(?:换成|换为|改成|改为)(?:轻快|欢快|舒缓|安静|动感|热血|忧伤|史诗)(?:的|的音乐|的配乐)?$/.test(
      s,
    )
  )
    return
  if (/^(刚才|刚刚)(这段|选中|这里|第?\d)/.test(s)) return
  const ref = s.match(reference)
  const body = s.slice(ref?.[0].length ?? 0)
  const change = body.match(/^(.*?)(改成|改为|改到|调整为|调成|调到|换成|换为)(.*)$/)
  const relative = body.match(/^(.*?)再调?([快慢大小高低长短])(?:一?点儿?|一些)$/)
  if (change && relative) throw unsupported()
  if (!change && !relative) {
    if (/^再调?[快慢大小高低长短]/.test(body) || (ref && /改|调整|换成|再调/.test(body))) throw unsupported()
    return
  }
  const name = change?.[1] ?? relative![1]
  const subject = subjects.find(([pattern]) => pattern.test(name))
  if (name && !subject) {
    if (ref) throw unsupported()
    return
  }
  if (!ref && change && !/^(改成|改为|改到|换成|换为)$/.test(change[2])) return
  return { subject, value: change?.[3], direction: relative?.[2], standalone: !ref && !!subject && !!change }
}

function kind(op: Operation) {
  if (op.kind === 'effect') return op.effect!
  return op.detached ? 'detached' : op.kind
}

function durationEdit(t: Timeline, op: Operation, seconds: number) {
  const { start, duration } = outputSpan(t, op.start, op.end)
  if (!duration || seconds <= 0 || start + seconds > t.duration + 1e-8)
    throw Error('时长必须为正数且不能超出当前成片范围')
  const end = toSource(t, start + seconds, 'left')
  const span = outputSpan(t, op.start, end)
  if (Math.abs(span.start - start) > 1e-8 || Math.abs(span.duration - seconds) > 1e-8)
    throw Error('交叠转场中的时长无法精确修改，请在时间线上调整')
  return { ...op, end }
}

function adjust(
  project: Project,
  op: Operation,
  value?: string,
  direction?: string,
  field?: string,
  literal?: string,
) {
  const id = kind(op)
  const caption = id === 'caption' || id === 'subtitle'
  if (caption && field !== '时长' && value === '\uE000' && literal?.trim())
    return { op: { ...op, text: literal.trim() }, message: '已修改字幕文字' }
  if (field === '文字') throw unsupported()

  const match = value?.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(%|成|倍速|倍|x|秒|毫秒|db|像素|px)?$/)
  if (!match && !direction) throw unsupported()
  const unit = match?.[2]
  const n = Number(match?.[1])
  const step = (prev: number, positive: string, negative: string, delta = 0.1) => {
    if (!direction || !(positive + negative).includes(direction)) throw unsupported()
    return Number((prev + (positive.includes(direction) ? delta : -delta)).toFixed(6))
  }

  if (op.kind === 'volume' || op.kind === 'music') {
    if (unit && unit !== '%' && unit !== '成') throw unsupported()
    const old = op.value ?? (op.detached ? 1 : 0.25)
    const next = direction ? step(old, '大高', '小低') : n / (unit === '成' ? 10 : unit || n > 1 ? 100 : 1)
    const label = op.kind === 'volume' ? '原声音量' : op.detached ? '分离音频音量' : '配乐音量'
    return { op: { ...op, value: next }, message: label + '已改为 ' + Number((next * 100).toFixed(4)) + '%' }
  }
  if (op.kind === 'speed' || op.kind === 'zoom' || op.kind === 'motion') {
    const speed = op.kind === 'speed'
    if (unit && unit !== '倍' && unit !== 'x' && unit !== (speed ? '倍速' : '%')) throw unsupported()
    const next = direction
      ? speed
        ? step(op.value!, '快', '慢')
        : step(op.value!, '大', '小', op.kind === 'motion' ? 0.05 : 0.1)
      : unit === '%'
        ? n / 100
        : n
    const label = speed ? '速度' : op.kind === 'zoom' ? '缩放' : '推镜'
    return { op: { ...op, value: next }, message: label + '已改为 ' + next + ' 倍' }
  }
  if (id === 'transition' || id === 'fade' || caption) {
    if (!direction && unit !== '秒' && unit !== '毫秒') throw unsupported()
    const timeline = id === 'transition' ? undefined : compile(project)
    const old = timeline ? outputSpan(timeline, op.start, op.end).duration : Number(op.params?.duration)
    const seconds = direction ? step(old, '长', '短') : n / (unit === '毫秒' ? 1000 : 1)
    return {
      op: timeline
        ? durationEdit(timeline, op, seconds)
        : { ...op, params: { ...op.params, duration: seconds } },
      message: (caption ? '字幕' : '转场') + '时长已改为 ' + seconds + ' 秒',
    }
  }
  if (op.kind === 'effect' && !direction) {
    const parameter =
      field ?? (['noise', 'denoise', 'blur'].includes(id) ? '强度' : id === 'voice' ? '增益' : undefined)
    if (parameter) {
      const { params, scope } = effectOptions(parameter + value, id)
      if (scope || Object.keys(params).length !== 1) throw unsupported()
      return {
        op: { ...op, params: { ...op.params, ...params } },
        message: definition(id).title + parameter + '已改为 ' + value,
      }
    }
  }
  throw Error('不支持这样修改所指的操作，请在指令列表中手动调整')
}

export function followUp(text: string, project: Project, targets: string[], model = false) {
  let literal: string | undefined
  const masked = text.replace(/“([^”]*)”|「([^」]*)」|"([^"]*)"|‘([^’]*)’|'([^']*)'/g, (_, ...groups) => {
    literal = groups.slice(0, 5).find((v) => v !== undefined)
    return '\uE000'
  })
  const clauses = normalizeCommand(masked.replace(/\r?\n/g, ','))
    .split(/[,。;!?、]+|然后|接着|并且/)
    .filter(Boolean)
  const edit = clauses.map(request).find((r) => !!r)
  if (!edit) return
  // With no prior edit, "set the original volume to 40%" is a new
  // request. Explicit references must still resolve to an existing edit.
  if (model && !targets.length && edit.standalone) return
  if (clauses.length !== 1) throw Error('请将追问与其他指令分开提交，当前操作保持不变')

  if (!targets.length) throw Error('没有可修改的上一条操作，请先选择一轮剪辑指令')
  const byId = new Map(project.operations.map((o) => [o.id, o]))
  if (targets.some((id) => !byId.has(id))) throw Error('所指的操作已失效，请重新选择一轮剪辑指令')
  const referenced = [...new Set(targets)].map((id) => byId.get(id)!)
  let changed: Operation[]
  let message: string
  if (edit.status) {
    const restore = edit.status === 'applied'
    const selected = referenced.filter((o) => (o.status === 'disabled') === restore)
    if (!selected.length) throw Error(restore ? '所指的操作没有被停用' : '所指的操作已全部停用')
    changed = selected.map((o) => ({ ...o, status: edit.status }))
    message = (restore ? '已恢复 ' : '已停用 ') + changed.length + ' 条操作'
  } else {
    const choices = referenced.filter((o) => !edit.subject || edit.subject[1].includes(kind(o)))
    if (!choices.length) throw Error('上一轮没有与该参数匹配的操作，请检查所指的指令')
    if (choices.length !== 1) throw Error('上一轮包含多条可能的操作，请明确参数或在列表中单独调整')
    const result = adjust(project, choices[0], edit.value, edit.direction, edit.subject?.[2], literal)
    changed = [result.op]
    message = result.message
  }
  // The user owns these edits now. Preserve IDs, source links, order and
  // the queue status of parameter edits, even for a paused plan.
  for (const op of changed) {
    delete op.autoPlan
    byId.set(op.id, op)
  }
  validateAll(changed, project)
  const operations = project.operations.map((o) => byId.get(o.id)!)
  const t = compile({ ...project, operations })
  if (!t.duration) throw Error('这会删除整个视频，请保留至少一段画面')
  checkAppliedEffects(
    changed.filter((o) => o.status === 'applied'),
    t,
  )
  return { operations, ids: changed.map((o) => o.id), message }
}
