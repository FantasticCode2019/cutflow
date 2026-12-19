import { finishingOps } from './finishing'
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
  fade: boolean
  motion: boolean
  overlay: boolean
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

/** Leave single edits and the interactive highlight picker to their existing handlers. */
export function parseBrief(text: string): Brief | null {
  const prompt = text.trim()
  const clean = prompt
    .normalize('NFKC')
    .toLowerCase()
    .replace(/“[^”]*”|「[^」]*」|"[^"]*"/g, '')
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

  const clauses = clean
    .split(/[,。;!？?]|但是|但要|然后/)
    .map((s) => s.split(/不需要|不要|无需|不用|别加|不加|不配|不想|取消/)[0])
  const positive = clauses.join(',')
  const requested = positive.replace(
    /(?:删除|去掉|移除|去除)(?:背景)?(?:音乐|配乐|字幕|转场|推镜|补充画面|b-?roll)/g,
    '',
  )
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
    positive,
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
  const { selected, missedDemo } = highlights(p.transcript, timeline, brief)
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
    let steps: Operation[]
    try {
      steps = finishingOps(staged, timeline, kind, brief.prompt)
    } catch (e) {
      if (!(e instanceof Error) || e instanceof TypeError) throw e
      warnings.push(e.message)
      continue
    }
    stage(steps)
  }
  return { operations, warnings }
}
