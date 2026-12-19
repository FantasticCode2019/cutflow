import { checkAppliedEffects, definition, effectMatch, effectPrompt, parameterFragment } from './effects'
import { matchesMood, soundtrackAssets } from './finishing'
import {
  clipAt,
  compile,
  outputSpan,
  toOutput,
  toSource,
  validate,
  validateOutputCuts,
  type OutputCut,
} from './timeline'
import type { Clip, Operation, Project, Timeline } from './types'

const digits = '零一二三四五六七八九'
function numberOf(word: string) {
  if (/^[\d.]+$/.test(word)) return Number(word)
  const [whole, fraction] = word.replace(/两/g, '二').replace(/〇/g, '零').split('点')
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }
  let sum = 0
  let current = 0
  for (const char of whole) {
    if (units[char]) {
      sum += (current || 1) * units[char]
      current = 0
    } else current = current * 10 + digits.indexOf(char)
  }
  return sum + current + (fraction ? Number('0.' + [...fraction].map((c) => digits.indexOf(c)).join('')) : 0)
}

export function normalizeCommand(command: string) {
  return command
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s/g, '')
    .replace(/分贝/g, 'db')
    .replace(/负(?=[\d零〇一二两三四五六七八九十百])/g, '-')
    .replace(/百分之([\d.零〇一二两三四五六七八九十百点]+)/g, (_, n) => numberOf(n) + '%')
    .replace(
      /[零〇一二两三四五六七八九十百千点]+(?=分|毫秒|秒|倍|%|成|db|lufs|[到至]第?[\d零一二两三四五六七八九十])/g,
      (n) => (n === '点' ? n : String(numberOf(n))),
    )
    .replace(/半秒/g, '0.5秒')
    .replace(
      /(\d+(?::\d+){1,2}(?:\.\d+)?)秒?/g,
      (_, stamp: string) => stamp.split(':').reduce((n, part) => n * 60 + Number(part), 0) + '秒',
    )
    .replace(/(\d+)分(?:钟)?(?:(\d+(?:\.\d+)?)秒)?/g, (_, m, s) => Number(m) * 60 + Number(s ?? 0) + '秒')
    .replace(/(\d)s(?![a-z])/g, '$1秒')
    .replace(/秒钟/g, '秒')
}

// Protect quoted text before tokenizing so punctuation, numbers and edit verbs
// inside subtitles cannot become new instructions.
function phrases(prompt: string) {
  const quoted: string[] = []
  const masked = prompt.replace(/“([^”]*)”|「([^」]*)」|"([^"]*)"|‘([^’]*)’|'([^']*)'/g, (_, ...matches) => {
    quoted.push(matches.slice(0, 5).find((x) => x !== undefined))
    return '\uE000'
  })
  const parts = masked
    .split(
      /[，,。；;！？!\n]+|然后|接着|并且|再(?=把|将|删|剪|去|分割|加|放|调)|并(?=把|将|删|剪|去|分割|加|放|调)/,
    )
    .map((x) => x.trim())
    .filter(Boolean)
  const result: { command: string; literal?: string }[] = []
  for (let i = 0; i < parts.length; i++) {
    let raw = parts[i]
    if (
      /(?:秒|这里|此处|现在)(?:开始|起)?$/.test(raw) &&
      !/删|去掉|剪|切|分割|加|字幕|放大|音量|倍速/.test(raw) &&
      parts[i + 1]
    )
      raw += parts[++i]
    if (parts[i + 1] && /^(?:持续|显示|时长)/.test(parts[i + 1])) raw += parts[++i]
    if (parts[i + 1] && /音乐|配乐|bgm/i.test(raw) && /^音量/.test(parts[i + 1])) raw += parts[++i]
    while (
      parts[i + 1] &&
      parameterFragment(normalizeCommand(parts[i + 1])) &&
      effectMatch(normalizeCommand(raw))
    )
      raw += parts[++i]
    let literal: string | undefined
    if (raw.includes('\uE000')) {
      if (raw.indexOf('\uE000') !== raw.lastIndexOf('\uE000')) throw new Error('请把不同的字幕分成多条指令')
      literal = quoted.shift()
    } else if (raw.includes('字幕')) {
      const match = raw.match(/字幕\s*(?:内容)?\s*(?:为|是|写上|写|[:：])?\s*(.+)$/)
      if (match) {
        literal = match[1]
        raw = raw.slice(0, raw.indexOf('字幕') + 2)
      }
    }
    const command = normalizeCommand(raw)
    if (/删|剪掉|去掉/.test(command) && !/不要|不删|别删|字幕|音乐/.test(command)) {
      const ends = command.match(
        /(?:开头|片头|前)(\d+(?:\.\d+)?秒)?(?:和|及|与)(?:结尾|片尾|后|最后)各?(\d+(?:\.\d+)?秒)/,
      )
      if (ends) {
        result.push({ command: '剪掉开头' + (ends[1] ?? ends[2]) }, { command: '剪掉结尾' + ends[2] })
        continue
      }
    }
    result.push({ command, literal })
  }
  return result
}

type Action = Pick<Operation, 'kind' | 'text' | 'assetId' | 'value' | 'effect' | 'params'> & {
  scope?: string
}

function volume(command: string) {
  if (/静音|关闭原声|去掉原声|去掉声音|消音/.test(command)) return 0
  const match =
    command.match(/(\d*\.?\d+)(%|成)/) ?? command.match(/(?:音量|原声|声音)[^\d]*?(\d*\.?\d+)(?![\d.秒])/)
  if (!match) return undefined
  const n = Number(match[1])
  if (match[2] === '成') return n / 10
  return match[2] === '%' || n > 1 ? n / 100 : n
}

function action(command: string, project: Project, literal?: string): Action {
  if (/不要|不需要|别删|不删|取消|恢复/.test(command)) throw new Error('请在指令列表中调整或停用对应的操作')
  const fx = effectPrompt(command, project, literal)
  if (/(?:^|[^\d秒])-[\d.]/.test(fx?.scope ?? command)) throw new Error('时间、音量和倍数不能为负数')
  if (fx) return fx
  if (/字幕/.test(command)) {
    if (!literal?.trim() || /删除|去掉|放大|取消/.test(command))
      throw new Error('请明确给出字幕文字，例如「加字幕“欢迎观看”」')
    return { kind: 'caption', text: literal.trim() }
  }
  if (/音乐|配乐|bgm/.test(command)) {
    if (/删除|去掉|移除|取消|关闭/.test(command)) throw new Error('请在指令列表中禁用对应的音乐')
    const audio = soundtrackAssets(project)
    const asset = literal ? audio.find((a) => a.name.includes(literal)) : audio.at(-1)
    if (!asset) throw new Error('请先导入要使用的背景音乐')
    return { kind: 'music', assetId: asset.id, value: volume(command) ?? 0.25 }
  }
  if (/停顿|静默|静音片段|删.*静音|去掉静音|空白/.test(command)) throw new Error('请单独使用「删除静音」指令')
  if (/音量|原声|静音|消音|声音/.test(command)) {
    const value = volume(command)
    if (value === undefined) throw new Error('请指定目标音量，例如「音量调到 50%」')
    return { kind: 'volume', value }
  }
  if (/分割|切开|切一刀|切分|拆分|剪一刀|切刀/.test(command)) return { kind: 'split' }
  if (/删|剪掉|去掉|移除|裁掉|切掉|去除|只保留|剪成|剪到/.test(command)) return { kind: 'cut' }
  const multiple =
    command.match(/(\d*\.?\d+)(?:倍|x)/) ??
    command.match(/(?:倍速|速度|放慢|加速|放大|缩放)[^\d]*?(\d*\.?\d+)(?![\d.秒])/)
  if (/放大|缩放|拉近/.test(command)) return { kind: 'zoom', value: multiple ? Number(multiple[1]) : 1.2 }
  if (/倍速|速度|加速|放慢|慢放|减速|快放|\d[x倍]/.test(command)) {
    const value = multiple
      ? Number(multiple[1])
      : /慢|减速/.test(command)
        ? 0.8
        : /加速|快放/.test(command)
          ? 1.5
          : undefined
    if (value === undefined) throw new Error('请指定倍速，例如「这段调到 1.5 倍速」')
    return { kind: 'speed', value }
  }
  throw new Error('暂时无法理解这条指令，试试「剪掉开头 2 秒」或「在这里分割」')
}

function interval(s: string, kind: Action['kind'], t: Timeline, now: number, clip: Clip): [number, number] {
  const total = t.duration
  const range = s.match(/(\d+(?:\.\d+)?)秒?(?:到|至|~|-|–|—)第?(\d+(?:\.\d+)?)秒/)
  const seconds = s.match(/(\d+(?:\.\d+)?)秒/)
  const n = seconds ? Number(seconds[1]) : undefined
  if (kind === 'split') {
    if (range) throw new Error('请为每条分割指令指定一个时间点')
    const at = n ?? now
    if (!t.clips.some((c) => c.start < at && at < c.end)) throw new Error('请在片段内部选择分割点')
    return [at, at]
  }
  if (range) {
    if (/保留|剪成|剪到/.test(s)) throw new Error('请直接指定需要删除的范围')
    return [Number(range[1]), Number(range[2])]
  }
  if (n !== undefined) {
    if (/只保留|剪成|剪到/.test(s)) return /最后|结尾|片尾/.test(s) ? [0, total - n] : [n, total]
    if (/往前|向前|刚才|刚刚|倒退|这里前|前面的|上\d/.test(s)) return [Math.max(0, now - n), now]
    if (/往后|向后|接下来|之后的|这里后|后面的|下\d/.test(s)) return [now, Math.min(total, now + n)]
    if (/开头|片头|开场|最初|前面|头部|(?:前|头)\d/.test(s)) return [0, n]
    if (/结尾|片尾|末尾|最后|尾部|后面|后\d/.test(s)) return [total - n, total]
    if (/从\d|从第|在第|在\d|第\d|秒开始|秒起/.test(s)) {
      const length = s.match(/(?:持续|显示|时长)(\d+(?:\.\d+)?)秒/)
      if (kind === 'cut' && !/到结尾|到片尾|到末尾|之后|以后|秒起|秒开始/.test(s))
        throw new Error('请指定要剪掉的起止时间')
      return [n, Math.min(total, n + (length ? Number(length[1]) : kind === 'caption' ? 3 : total))]
    }
    return [now, Math.min(total, now + n)]
  }
  if (/全片|全程|全部|整个视频|整段视频|整条/.test(s)) return [0, total]
  if (/这段|这部分|选中|片段|当前段/.test(s)) return [clip.start, clip.end]
  if (kind === 'caption') return [now, Math.min(now + 3, total)]
  if (/从这里|从现在|从此处|这里开始/.test(s)) return [now, total]
  if (kind === 'music') return [0, total]
  if (kind === 'cut') throw new Error('请指定要剪掉的时间范围，或选中片段说「删除这段」')
  return [clip.start, clip.end]
}

/** All explicit timecodes in one prompt refer to the same visible timeline. */
export function parseCommands(prompt: string, project: Project, time: number, selected?: Clip): Operation[] {
  const t = compile(project)
  if (!t.duration) throw new Error('请先把视频添加到时间线')
  const now = Math.max(0, Math.min(time, t.duration))
  const clip = selected ?? t.clips[clipAt(t, now)]
  const ops: Operation[] = []
  const ranges: OutputCut[] = []
  for (const { command: raw, literal } of phrases(prompt)) {
    const { scope: command = raw, ...act } = action(raw, project, literal)
    // An unanchored caption follows the playhead after preceding edits. For
    // example, trimming the intro must not erase the next command's title.
    const follow =
      act.kind === 'caption' &&
      ops.length > 0 &&
      !/秒|这段|这部分|选中|片段|当前段|全片|全程|全部|整个视频|整段视频|整条/.test(command)
    const view = follow
      ? compile({
          ...project,
          operations: [...project.operations, ...ops.map((op) => ({ ...op, status: 'applied' as const }))],
        })
      : t
    const at = follow ? toOutput(view, toSource(t, now)) : now
    const full =
      act.kind === 'effect' &&
      (definition(act.effect).whole || (act.effect === 'transition' && !/秒|选中|这段/.test(command)))
    const [a, b] = full
      ? [0, view.duration]
      : interval(
          command,
          act.kind === 'effect' && definition(act.effect).text ? 'caption' : act.kind,
          view,
          at,
          clip,
        )
    if (act.effect === 'camera' && act.params && !/入点|偏移|offset/.test(raw)) act.params.offset = a

    if (a < 0 || b > view.duration + 1e-8 || a >= view.duration || b < a) {
      throw new Error('请在当前成片时长内指定有效的时间范围')
    }
    const anchored =
      !full &&
      !/秒|全片|全程|全部|整条|整个视频/.test(command) &&
      a === clip.start &&
      b === clip.end &&
      view.clips.some(
        (c) =>
          c.start === a &&
          c.end === b &&
          c.sourceStart === clip.sourceStart &&
          c.sourceEnd === clip.sourceEnd,
      )
    const start = anchored ? clip.sourceStart : toSource(view, a)
    const end = act.kind === 'split' ? start : anchored ? clip.sourceEnd : toSource(view, b, 'left')
    const op: Operation = { ...act, id: crypto.randomUUID(), start, end, status: 'pending', prompt }
    validate(op, project)
    if (act.kind === 'cut' && !anchored) ranges.push({ start: a, end: b, op })
    ops.push(op)
  }
  if (!ops.length) throw new Error('请输入剪辑指令')
  validateOutputCuts(project, t, ranges)
  const cuts = ops.filter((op) => op.kind === 'cut').map((op) => ({ ...op, status: 'applied' as const }))
  if (cuts.length && !compile({ ...project, operations: [...project.operations, ...cuts] }).duration) {
    throw new Error('这会删除整个视频，请缩短范围或先分割片段')
  }
  if (ops.some((o) => o.kind === 'effect')) {
    const result = compile({
      ...project,
      operations: [...project.operations, ...ops.map((o) => ({ ...o, status: 'applied' as const }))],
    })
    checkAppliedEffects(ops, result)
  }
  return ops
}

function latestSilenceBatch(operations: Operation[]) {
  const silence = (op: Operation) => op.kind === 'cut' && op.prompt === '删除静音'
  // A newer batch can be inserted before the pending tail of a paused one.
  // Keep disabled entries in the numbering so a second correction is stable.
  let at = operations.findLastIndex((op) => silence(op) && op.status !== 'pending')
  if (at < 0) at = operations.findIndex(silence)
  if (at < 0) return []
  const { batchId } = operations[at]
  if (batchId) return operations.filter((op) => silence(op) && op.batchId === batchId)
  // Older projects lack batch IDs. Detection used to append source-ordered
  // blocks, with a restart or another operation separating successive runs.
  const adjacent = (a: Operation, b: Operation) =>
    silence(a) && silence(b) && !a.batchId && !b.batchId && a.start < b.start
  let start = at,
    end = at + 1
  while (start > 0 && adjacent(operations[start - 1], operations[start])) start--
  while (end < operations.length && adjacent(operations[end - 1], operations[end])) end++
  return operations.slice(start, end)
}

// Corrections change the existing instructions as a single undoable edit.
// Never reinterpret a partially recognized correction as a new trim.
export function correctPlan(prompt: string, project: Project) {
  if (/[“「"‘']/.test(prompt)) return
  const phrases = prompt
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .split(/[,。!;、]+|然后/)
    .filter(Boolean)
  if (!phrases.length) return
  const corrections = phrases.map((phrase) => {
    if (/^(?:停一下|暂停|先停一下)(?:剪辑)?$/.test(phrase)) return { type: 'pause' } as const
    if (/^(?:不需要|不要|移除|取消|去掉|删除)(?:所有|全部)?(?:过黑)?转场了?$/.test(phrase))
      return { type: 'fade' } as const
    const music = phrase.match(
      /^(?:把)?(?:配乐|背景音乐|音乐)(?:换成|换为|改成|改为)(轻快|欢快|舒缓|安静|动感|热血|忧伤|史诗)(?:的|的音乐|的配乐)?$/,
    )
    if (music) return { type: 'music', mood: music[1] } as const
    const gap = phrase.match(
      /^(?:把)?(?:刚才)?(保留|恢复)?(?:刚才)?(?:删掉的|删除的)?第([\d零一二两三四五六七八九十百]+)(?:个|段|处)(?:停顿|静音)(?:片段)?(保留|恢复|不要删)?$/,
    )
    if (gap && (gap[1] || gap[3])) return { type: 'restore', n: numberOf(gap[2]) } as const
  })
  if (corrections.every((c) => !c || c.type === 'pause')) return
  if (corrections.includes(undefined)) throw Error('未识别全部修改要求，请分别调整，当前指令保持不变')
  const operations = project.operations.slice()
  const gaps = latestSilenceBatch(operations)
  const messages: string[] = []
  let changed = false
  for (const c of corrections) {
    if (c?.type === 'restore') {
      const target = gaps[c.n - 1]
      if (!target || target.status === 'disabled') {
        messages.push('最近一批没有可恢复的第 ' + c.n + ' 处停顿')
        continue
      }
      const restored = { ...target, status: 'disabled' as const }
      operations[operations.indexOf(target)] = restored
      gaps[c.n - 1] = restored
      const timeline = compile({ ...project, operations })
      messages.push(
        outputSpan(timeline, target.start, target.end).duration > 0
          ? '已保留第 ' + c.n + ' 处停顿'
          : '该停顿仍被其他裁剪覆盖',
      )
      changed = true
    }
    if (c?.type === 'fade') {
      let count = 0
      operations.forEach((op, i) => {
        if (
          (op.kind === 'fade' || (op.kind === 'effect' && op.effect === 'transition')) &&
          op.status !== 'disabled'
        ) {
          operations[i] = { ...op, status: 'disabled' }
          count++
        }
      })
      messages.push(count ? '已停用 ' + count + ' 处转场' : '暂无转场')
      if (count) changed = true
    }
    if (c?.type === 'music') {
      const tracks = operations.filter(
        (op) => op.kind === 'music' && !op.detached && op.status !== 'disabled',
      )
      if (tracks.length !== 1) {
        messages.push(tracks.length ? '请在音乐轨中选择要替换的配乐' : '尚未添加配乐')
        continue
      }
      const track = tracks[0]
      const choices = soundtrackAssets(project).filter(
        (a) => a.id !== track.assetId && matchesMood(a.name, c.mood),
      )
      if (!choices.length) {
        messages.push('请先导入文件名标有「' + c.mood + '」风格的配乐')
        continue
      }
      const duration = track.end - track.start
      const best = choices.sort(
        (a, b) => Math.abs(a.duration - duration) - Math.abs(b.duration - duration),
      )[0]
      operations[operations.indexOf(track)] = { ...track, assetId: best.id, mediaOffset: undefined }
      messages.push('配乐已换为 ' + best.name)
      changed = true
    }
  }
  return {
    operations,
    changed,
    message: messages.join('。'),
    omitTransitions: corrections.some((c) => c?.type === 'fade'),
    musicMood: corrections.findLast((c) => c?.type === 'music')?.mood,
  }
}
