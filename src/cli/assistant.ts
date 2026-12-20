import { localStickerCommands, looksLikeStickerCommand } from '../core/stickerCommands'
import { stickerPlan, stageStickerPlan } from '../core/stickerPlan'
import { bundledStickers } from './stickerAssets'
import { translationCues, translationLanguages, type TranslationLanguage } from '../core/captionTranslation'
import { checkProject } from '../core/document'
import { editFps } from '../core/editClock'
import { briefRequest } from '../core/modelBrief'
import { parseBrief, roughCut } from '../core/roughCut'
import { withTranscript } from '../core/scriptEdits'
import {
  isTranscriptionScope,
  withScopedTranscript,
  type TranscriptionScope,
} from '../core/transcriptionScope'
import { editions, saveEditions } from '../core/subtitleLibrary'
import { clipAt, outputSpan } from '../core/timeline'
import { checkTrackLocks } from '../core/trackLocks'
import { captionOps } from '../core/transcript'
import type { Operation, Project } from '../core/types'
import { createIntelligence } from '../desktop/aiTasks'
import { capabilities, plan } from '../desktop/intelligence'
import { analyzeSilence } from '../desktop/silence'
import { transcribeTimeline } from '../desktop/transcription'
import { translateCaptions } from '../desktop/translation'
import { CliError, invalid, object, text } from './io'

export const assistantFields = {
  transcribe: ['language', 'scope', 'start', 'end'],
  plan: ['prompt', 'at', 'includeText', 'local', 'sticker'],
  translate: ['target', 'layout'],
  silence: [],
  rough: ['prompt', 'local'],
}

// Pre-existing paused steps stay paused when an automation runs a new batch.
function apply(p: Project, steps: Operation[]) {
  if (!steps.length) return p
  const operations = p.operations.slice()
  const firstPending = operations.findIndex((op) => op.status === 'pending')
  operations.splice(
    firstPending < 0 ? operations.length : firstPending,
    0,
    ...steps.map((op) => ({ ...op, status: 'applied' as const })),
  )
  return { ...p, operations }
}

export async function assist(
  p: Project,
  task: string,
  data: Record<string, unknown>,
  signal: AbortSignal,
  allowRemote: boolean,
  progress: (message: string) => void,
): Promise<Project> {
  signal.throwIfAborted()
  if (!Object.hasOwn(assistantFields, task)) invalid('未知的助手任务')
  object(data, task, assistantFields[task as keyof typeof assistantFields])
  const timeline = checkProject(p)
  if (!timeline.duration) throw Error('请先在时间线添加视频')
  const locks = new Set(p.trackLocks)
  const requireCaptions = () => {
    if (locks.has('caption')) throw Error('字幕轨已锁定，请先解锁')
  }
  const prompt = () => {
    const value = text(data.prompt, 'prompt').trim()
    if (value.length > 2000) invalid('剪辑指令最多 2000 个字符')
    return value
  }
  const authorize = (scope: string) => {
    if (allowRemote !== true)
      throw new CliError('REMOTE_DENIED', '需要发送' + scope + '，同意后请添加 --allow-remote', 4)
  }
  const recognize = (language: 'auto' | 'zh' | 'en', localOnly = false, scope?: TranscriptionScope) =>
    transcribeTimeline(p, language, signal, progress, undefined, scope, (detail) => {
      if (localOnly) throw Error('本机粗剪需要本地 Whisper 或已导入的逐字稿')
      if (allowRemote !== true) throw new CliError('REMOTE_DENIED', detail + '同意后请添加 --allow-remote', 4)
      progress(detail)
      return true
    })
  let next: Project
  switch (task) {
    case 'transcribe': {
      const { language = 'auto', scope, start, end } = data
      if (language !== 'auto' && language !== 'en' && language !== 'zh')
        invalid('转录语言支持 auto、zh 或 en')
      requireCaptions()
      const range =
        start !== undefined || end !== undefined
          ? { scope, start, end }
          : scope === undefined
            ? undefined
            : { scope }
      if (range !== undefined && !isTranscriptionScope(range))
        invalid('scope 支持 output、selection、full，只有 selection 需要成片秒数 start 和 end')
      if (range?.scope === 'selection' && range.end > timeline.duration + 1e-8)
        invalid('转录选区超出成片时长')
      const cues = await recognize(language, false, range)
      next = { ...p, ...withScopedTranscript(p, cues, range) }
      break
    }
    case 'translate': {
      const { target, layout = 'source-first' } = data
      if (typeof target !== 'string' || !Object.hasOwn(translationLanguages, target))
        invalid('不支持该目标语言')
      if (
        layout !== 'source-first' &&
        layout !== 'translation-first' &&
        layout !== 'source' &&
        layout !== 'translation'
      )
        invalid('无效的字幕排版')
      requireCaptions()
      if (!p.transcript?.length) throw Error('请先识别语音或导入逐字稿')
      const language = target as TranslationLanguage
      const { sets } = editions(p)
      const values = sets.get(language)!.translations
      const needed = translationCues(p, timeline).filter((c) => !values.has(c.id))
      if (needed.length) {
        authorize('缺译的字幕原文')
        const translations = await translateCaptions(
          needed.map((c) => c.text),
          language,
          signal,
          progress,
          async () => allowRemote,
        )
        if (!translations) throw Error('已取消翻译')
        needed.forEach((cue, index) => values.set(cue.id, translations[index]))
      } else if (!values.size) throw Error('没有可翻译的完整语句')
      next = { ...p, ...saveEditions(p, sets, language, layout) }
      break
    }
    case 'plan': {
      const { at = 0, includeText = false, local = false, sticker } = data
      const request = prompt()
      if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > timeline.duration)
        invalid('at 应为成片范围内的秒数')
      if (typeof includeText !== 'boolean') invalid('includeText 必须为布尔值')
      if (typeof local !== 'boolean' || (local && includeText))
        invalid('本地规划无需逐字稿，请检查 local 和 includeText')
      const active = sticker === undefined ? undefined : text(sticker, 'sticker')
      if (active && !p.operations.some((o) => o.id === active && o.layer?.sticker && o.status === 'applied'))
        invalid('请从 info --full 选择已应用的贴纸操作 ID')
      const selected = timeline.clips[clipAt(timeline, at)]
      let steps: Operation[]
      if (local) {
        const entries = localStickerCommands(request, p, timeline, at, undefined, active)
        if (!entries) invalid('本地规划支持贴纸指令，请明确时间、贴纸和位置')
        steps = stickerPlan(p, timeline, entries, request)
      } else {
        authorize(includeText ? '剪辑指令、时间线信息和逐字稿节选' : '剪辑指令和时间线信息')
        progress('正在规划剪辑')
        steps = await plan(request, p, timeline, at, selected, signal, includeText, undefined, active)
      }
      if (active && !steps.some((o) => o.id === active))
        throw Error('方案未修改指定的贴纸，请检查指令和贴纸 ID')
      if (steps.some((o) => o.layer?.sticker)) {
        next = (await stageStickerPlan(p, steps, bundledStickers(signal))).next
      } else {
        if (active || looksLikeStickerCommand(request))
          throw Error('模型未生成贴纸方案，请单独描述贴纸、时间和位置')
        next = apply(p, steps)
      }
      break
    }
    case 'silence': {
      const gaps = await analyzeSilence(p, signal, undefined, progress)
      next = apply(
        p,
        gaps.filter((g) => outputSpan(timeline, g.start, g.end).duration > 0.04),
      )
      break
    }
    case 'rough': {
      const { local = false } = data
      if (typeof local !== 'boolean') invalid('local 必须为布尔值')
      const brief = parseBrief(prompt())
      if (!brief) invalid('请指定目标时长与内容，例如“剪辑成 30 秒的产品介绍，加字幕”')
      const useModel = !local && !!capabilities().llm
      if (brief.captions) requireCaptions()
      if (useModel) authorize('粗剪要求、完整可用语句、时长和匿名素材标签')
      let draft = p
      if (!p.transcript?.length) {
        const cues = await recognize(brief.language, local)
        draft = { ...p, ...(brief.captions ? withTranscript(p, cues) : { transcript: cues }) }
      } else if (brief.captions) {
        const linked = new Set(p.operations.filter((op) => op.kind === 'caption').map((op) => op.cueId))
        const missing = p.transcript.filter((c) => !linked.has(c.id))
        if (missing.length) draft = { ...p, operations: p.operations.concat(captionOps(missing)) }
      }
      const gaps = brief.silence ? await analyzeSilence(draft, signal, undefined, progress) : []
      let selection
      if (useModel) {
        progress('正在由模型选择语句')
        const request = briefRequest(draft, brief)
        const ask = createIntelligence(async () => allowRemote)
        selection = request.decode(await ask('brief', request.payload, signal))
      }
      const { operations, warnings } = roughCut(draft, brief, gaps, selection)
      for (const warning of warnings) progress(warning)
      next = apply({ ...draft, ratio: brief.ratio ?? draft.ratio }, operations)
      break
    }
    default:
      invalid('未知的助手任务')
  }
  signal.throwIfAborted()
  const after = checkProject(next)
  if (after.duration < 1 / editFps(after.fps) - 1e-8) throw Error('请至少保留一帧画面')
  checkTrackLocks(locks, p, timeline, next, after)
  return next
}
