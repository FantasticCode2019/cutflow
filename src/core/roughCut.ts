import { finishingOps, matchesMood, soundtrackAssets } from './finishing'
import { normalizeCommand, parseCommands } from './commands'
import { effectMatch, effectOptions, effects, parameterFragment } from './effects'
import { transitionStyles } from './transitions'
import { selectLines } from './scriptEdits'
import { compile, outputSpan } from './timeline'
import { suggestHighlights } from './transcript'
import type { Cue, Operation, Project, Timeline } from './types'

export interface Brief {
  seconds: number
  ratio?: Project['ratio']
  language: 'auto' | 'zh' | 'en'
  captions: boolean
  silence: boolean
  music: boolean
  musicMood?: string
  omitTransitions?: boolean
  fade: boolean
  motion: boolean
  overlay: boolean
  effects?: string[]
  prompt: string
}

function spokenNumber(word: string) {
  let total = 0,
    digit = 0
  for (const c of word.replaceAll('两', '二').replaceAll('〇', '零')) {
    if (c === '十' || c === '百') {
      total += (digit || 1) * (c === '十' ? 10 : 100)
      digit = 0
    } else digit = digit * 10 + '零一二三四五六七八九'.indexOf(c)
  }
  return String(total + digit)
}

const effectNames = [
  ...Object.values(effects).map((d) => d.title.toLowerCase()),
  ...Object.values(transitionStyles).map((style) => style + '转场'),
  '调色',
  '防抖',
  '均衡器',
  '响度归一',
  '自动闪避',
  '压低配乐',
  '抠像',
].sort((a, b) => b.length - a.length)

// Do not allow a recognized duration or "字幕" to swallow unrelated requests.
// Check the entire brief before starting transcription or changing the project.
function briefClauses(clean: string, target: string) {
  const finishes: string[] = []
  const base: string[] = []
  const clauses: string[] = []
  for (const raw of clean.replace(target, '').split(/[,。;!？?、]|但是|但要|然后|接着|并且|并/)) {
    if (clauses.length && parameterFragment(normalizeCommand(raw)) && effectMatch(clauses.at(-1)!))
      clauses[clauses.length - 1] += raw
    else clauses.push(raw)
  }
  for (const clause of clauses) {
    const positive = clause
      .split(/不需要|不要|无需|不用|别加|不加|不配|不想|取消/)[0]
      .replace(/(?:删除|去掉|移除|去除)(?:背景)?(?:音乐|配乐|字幕|转场|推镜|补充画面|b-?roll)/g, '')
    for (const part of positive.split(/以及|同时|(?<!柔)和(?!宽|高|水平|垂直|强度)|再(?=加|做|给|去|删)/)) {
      if (!part) continue
      const name =
        effectNames.find((n) => part.includes(n)) ??
        (/转场/.test(part) && /秒/.test(part) ? '转场' : undefined)
      const match = name && effectMatch(part)
      const scope = match ? effectOptions(normalizeCommand(part), match.id).scope : part
      const unknown = name
        ? scope
            .replace(name, '')
            .replace(/和/g, '')
            .replace(/(?:开头|片头|结尾|片尾|前|后|第)?\d+(?:\.\d+)?秒(?:到第?\d+(?:\.\d+)?秒)?/g, '')
        : part
            .replace(
              /(?:去掉|删除|去除|剪掉|去|移除|清理|删掉|消除)(?:所有|无效|多余|全部|长|明显|的)*(?:静音|停顿|静默|空白)(?:部分|片段)?/g,
              '',
            )
            .replace(
              /(?:中文|汉语|普通话|英语|英文)?的?字幕|(?:背景)?音乐|配乐|bgm|(?:过黑)?转场|淡入淡出|过黑|推镜|推近|动态缩放|渐进放大|补充画面|匹配画面|插入画面|b-?roll|辅助镜头/g,
              '',
            )
            .replace(
              /轻快|欢快|愉快|活泼|明快|开心|舒缓|平静|安静|轻柔|柔和|动感|热血|激情|忧伤|悲伤|电影感|宏大|史诗/g,
              '',
            )
            .replace(/16[:∶×x]9|9[:∶×x]16|1[:∶×x]1|横屏|竖屏|方形|原(?:始)?比例|画幅|比例|输出|导出/g, '')
            .replace(
              /保留|提取|突出|重点|关键|精华|亮点|核心|功能|部分|内容|片段|产品|演示|介绍|教程|口播|短片|短视频|宣传片|视频|成片|素材|完整语句/g,
              '',
            )
      const rest = unknown.replace(
        /请|帮我|把|将|给|为|对|做|加上|添加|加入|加|生成|开启|使用|应用|设置|进行|自动|智能|配上|搭配|最后|再|先|整个|全片|全程|全局|整段|全部|匹配|插入|的|这段|一段|一个|一条|它|打上|打|视频|成片|在|上/g,
        '',
      )
      if (rest) throw Error('粗剪未识别「' + part + '」，请拆开指令或改写，本次未执行')
      if (name) finishes.push(part)
      else base.push(part)
    }
  }
  return { base: base.join(','), finishes }
}

/** Leave single edits and the interactive highlight picker to their existing handlers. */
export function parseBrief(text: string): Brief | null {
  const prompt = text.trim()
  const clean = prompt
    .normalize('NFKC')
    .toLowerCase()
    .replace(/“[^”]*”|「[^」]*」|"[^"]*"/g, '…')
    .replace(/分贝/g, 'db')
    .replace(/\s+/g, '')
    .replace(/[零〇一二两三四五六七八九十百]+(?=分|秒)/g, spokenNumber)
    .replace(/(\d+(?:\.\d+)?)分(?:钟)?(?:(\d+)秒)?/g, (_, m, s) => Number(m) * 60 + Number(s ?? 0) + '秒')
  const target = clean.match(
    /(?:(?:剪辑|剪短|剪|精简|浓缩|缩短|压缩|制作|做)(?:成|为|至|到|出)|粗剪(?:成|到|为)?|(?:制作|做)(?=一[个条段部版支]))(?:一[个条段部版支])?(?:约|大约|不超过|最多|时长为)?(\d+(?:\.\d+)?)(?:秒|s)/,
  )
  if (!target) return null
  if (/^(?:制作|做)/.test(target[0]) && !/视频|短片|成片|宣传片|产品|演示|教程/.test(clean)) return null
  const prefix = clean.slice(0, target.index)
  if (
    /(?:不要|别|不需要|不用|禁止|选中|选区|当前片段|这段(?!视频|素材)|第\d+秒|字幕[:为])[^,。;]*$/.test(
      prefix,
    )
  )
    return null
  const seconds = Number(target[1])
  if (!Number.isFinite(seconds) || seconds <= 0) return null

  const { base: requested, finishes } = briefClauses(clean, target[0])
  const format = requested
    .replace(/[∶×x]/g, ':')
    .match(/(?<!\d)(?:16:9|9:16|1:1)(?!\d)/)?.[0] as Brief['ratio']
  const ratio =
    format ??
    (/竖屏/.test(requested)
      ? '9:16'
      : /横屏/.test(requested)
        ? '16:9'
        : /方形/.test(requested)
          ? '1:1'
          : /原(?:始)?比例/.test(requested)
            ? 'original'
            : undefined)
  const captions = /字幕/.test(requested)
  const language = /(?:中文|汉语|普通话)(?:的)?字幕/.test(requested)
    ? 'zh'
    : /(?:英语|英文)(?:的)?字幕/.test(requested)
      ? 'en'
      : 'auto'
  const silence = /(?:去掉|删除|去除|剪掉|去|移除|清理|删掉|消除)[^,]{0,8}(?:静音|停顿|静默|空白)/.test(
    requested,
  )
  const music = /配乐|音乐|bgm/.test(requested)
  const fade = /转场|淡入淡出|过黑/.test(requested)
  const motion = /推镜|推近|动态缩放|渐进放大/.test(requested)
  const overlay = /补充画面|匹配画面|插入画面|b-?roll|辅助镜头/.test(requested)
  if (
    !ratio &&
    !captions &&
    !silence &&
    !music &&
    !fade &&
    !motion &&
    !overlay &&
    !finishes.length &&
    !/产品|演示|教程|口播|短片|精华|重点|关键|亮点|介绍视频/.test(requested)
  )
    return null
  return {
    seconds,
    ...(ratio ? { ratio } : {}),
    language,
    captions,
    silence,
    music,
    fade,
    motion,
    overlay,
    ...(finishes.length ? { effects: finishes } : {}),
    prompt,
  }
}

// Fill the budget with whole demonstration lines first, then rank the remaining
// content independently. No transcript text is sent to an external service.
function highlights(cues: Cue[], t: Timeline, brief: Brief) {
  const demo = /产品|演示|示范|实操|功能|demo|product/i.test(brief.prompt)
  const primary: Cue[] = [],
    rest: Cue[] = []
  for (const cue of cues) {
    const length = outputSpan(t, cue.start, cue.end).duration
    if (length <= 0.001) continue
    const relevant =
      demo &&
      /演示|示范|展示|操作步骤|实操|点击|按钮|拖拽|切换|核心功能|使用方法|\b(?:demo|demonstrate|feature|click|drag|tap|toggle)\b/i.test(
        cue.text,
      )
    if (relevant) primary.push(cue)
    else rest.push(cue)
  }
  const first = suggestHighlights(primary, t, brief.seconds)
  const cost = first.reduce((sum, c) => sum + outputSpan(t, c.start, c.end).duration, 0)
  const selected = [...first, ...suggestHighlights(rest, t, brief.seconds - cost)].sort(
    (a, b) => a.start - b.start,
  )
  return {
    selected,
    missedDemo: !first.length && /产品演示|功能演示|产品展示|product demo/i.test(brief.prompt),
  }
}

export function roughCut(
  p: Project,
  brief: Brief,
  gaps: Operation[] = [],
  choice?: { cues: Set<string>; track?: string; overlays: Set<string> },
): { operations: Operation[]; warnings: string[] } {
  if (!p.transcript?.length) throw new Error('请先识别语音或导入逐字稿，再按目标时长粗剪')
  if (!Number.isFinite(brief.seconds) || brief.seconds <= 0) throw new Error('请指定有效的粗剪目标时长')
  const operations: Operation[] = [],
    warnings: string[] = []
  let staged = p
  let timeline = compile(staged)
  // Simulate only this batch. Previously paused steps must remain pending.
  function stage(steps: Operation[]) {
    if (!steps.length) return
    operations.push(...steps.map((op) => ({ ...op, status: 'pending' as const })))
    staged = {
      ...staged,
      operations: [...staged.operations, ...steps.map((op) => ({ ...op, status: 'applied' as const }))],
    }
    timeline = compile(staged)
  }

  if (brief.silence) {
    const existing = new Set(p.operations.map((o) => o.id))
    const visible = gaps.filter((g) => {
      if (g.kind !== 'cut' || g.status !== 'pending' || existing.has(g.id)) return false
      existing.add(g.id)
      return outputSpan(timeline, g.start, g.end).duration > 0.04
    })
    stage(visible)
  }
  const { selected, missedDemo } = choice
    ? {
        selected: p.transcript
          .filter((c) => choice.cues.has(c.id) && outputSpan(timeline, c.start, c.end).duration > 0.001)
          .sort((a, b) => a.start - b.start),
        missedDemo: false,
      }
    : highlights(p.transcript, timeline, brief)
  if (!selected.length)
    throw new Error(`当前成片中没有适合 ${brief.seconds} 秒预算的完整语句，请增加目标时长或检查逐字稿`)
  if (missedDemo) warnings.push('未匹配到时长合适的产品演示语句，已按其他文本重点选取')

  // selectLines treats an unchanged selection as a UI error. Here the cut
  // can already be complete and still need music, a transition or a new ratio.
  let cursor = 0,
    needsCut = false
  for (const cue of selected) {
    if (outputSpan(timeline, cursor, cue.start).duration > 0.001) needsCut = true
    cursor = Math.max(cursor, cue.end)
  }
  if (needsCut || outputSpan(timeline, cursor, timeline.sourceDuration).duration > 0.001)
    stage(selectLines(staged, selected, true))

  for (const kind of ['music', 'fade', 'motion', 'overlay'] as const) {
    if (!brief[kind]) continue
    if (kind === 'fade' && brief.omitTransitions) continue
    let steps: Operation[]
    try {
      if (
        kind === 'music' &&
        brief.musicMood &&
        !soundtrackAssets(staged).some((a) => matchesMood(a.name, brief.musicMood!))
      )
        throw Error('未匹配到' + brief.musicMood + '配乐，已跳过自动配乐')
      const pool =
        choice && kind === 'music'
          ? staged.assets.filter((a) => a.kind !== 'audio' || a.id === choice.track)
          : choice && kind === 'overlay'
            ? staged.assets.filter(
                (a) => a.kind !== 'video' || staged.sequence.includes(a.id) || choice.overlays.has(a.id),
              )
            : staged.assets
      steps = finishingOps(
        { ...staged, assets: pool },
        timeline,
        kind,
        kind === 'music' && brief.musicMood ? brief.musicMood + '的配乐' : brief.prompt,
      )
    } catch (e) {
      if (!(e instanceof Error) || e instanceof TypeError) throw e
      warnings.push(e.message)
      continue
    }
    stage(steps)
  }
  for (const request of brief.effects ?? []) {
    if (brief.omitTransitions && effectMatch(request)?.id === 'transition') continue
    // Resolve ranges on the retained picture, not the untrimmed source.
    // A rough-cut brief has no implicit selected clip, so use the whole cut.
    const steps = parseCommands('全片' + request, staged, 0)
    if (steps.some((op) => op.kind !== 'effect')) throw Error('粗剪无法应用效果「' + request + '」')
    stage(steps.map((op) => ({ ...op, prompt: request })))
  }
  return { operations, warnings }
}
