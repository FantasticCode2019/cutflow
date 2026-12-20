import { looksLikeStickerCommand, localStickerCommands } from '../core/stickerCommands'
import { stickerPlan, stageStickerPlan } from '../core/stickerPlan'
import { stickerImports } from './stickerImports'
import { briefRequest } from '../core/modelBrief'
import { useEffect, useState } from 'react'
import type { Capability, Bridge } from '../core/bridge'
import type { Operation, Project } from '../core/types'
import { silenceRequest, type Analysis } from '../core/assistantSession'
import { skillCommand } from '../core/skills/catalog'
import { parseCommands, correctPlan } from '../core/commands'
import { checkProject } from '../core/document'
import { parseBrief, roughCut, type Brief } from '../core/roughCut'
import { finishingOps, isOverlayRequest } from '../core/finishing'
import { followUp } from '../core/followUp'
import { reviewPlan } from '../core/planReview'
import { markPlan } from '../core/replan'
import { syncCaption } from '../core/bilingual'
import { withTranscript } from '../core/scriptEdits'
import { reviewSelection, type TranscriptionScope } from '../core/transcriptionScope'
import { captionOps } from '../core/transcript'
import { compile, outputSpan, validateAll } from '../core/timeline'
import { describe } from './common'
import type { Language } from './Transcript'
import type { useEditorProject } from './useEditorProject'
import type { useAssistantSession } from './useAssistantSession'
import type { useAssistantActivity } from './useAssistantActivity'

export type Suggestion = { type: 'fillers' | 'highlights'; seconds?: number }

interface Options {
  api: Pick<
    Bridge,
    | 'onTranscript'
    | 'transcript'
    | 'importSrt'
    | 'silence'
    | 'plan'
    | 'intelligence'
    | 'builtinSticker'
    | 'discardImports'
  >
  caps: Capability
  activity: ReturnType<typeof useAssistantActivity>
  assistant: ReturnType<typeof useAssistantSession>
  editor: ReturnType<typeof useEditorProject>
  openSkill: (launch: NonNullable<ReturnType<typeof skillCommand>>) => void
  apply: (op: Operation) => boolean | undefined
  tab: (key: 'script') => void
  suggest: (suggestion: Suggestion) => void
  report: (error: unknown) => void
  notify: (message: string) => void
}

export function useAssistantCommands({
  api,
  caps,
  activity,
  assistant,
  editor,
  apply,
  openSkill,
  tab,
  suggest,
  report,
  notify,
}: Options) {
  const { running, run, busy, work, pause, epoch, stopBefore } = activity
  const { analysis, checkpoint, remember, controls } = assistant
  const { includeText, model, prompt, type } = controls
  const { project: p, projectFile, edited, playback, undo, commit } = editor
  const { timeline: t, original, highlight, toggle, range, selected, clock } = playback
  const pending = p.operations.find((o) => o.status === 'pending')
  useEffect(() => {
    if (!running) return
    if (!pending || pending.id === stopBefore.current) {
      run(false)
      return
    }
    const id = epoch.current
    const timer = setTimeout(
      () => {
        if (id !== epoch.current) return
        const batch = p.operations.filter((o) => o.status === 'pending')
        let count = batch.length > 30 && pending.kind === 'cut' ? 10 : 1
        const operations = p.operations.map((o) => {
          if (o.id === stopBefore.current) count = 0
          if (o.status !== 'pending' || count <= 0 || o.prompt !== pending.prompt) return o
          count--
          return { ...o, status: 'applied' as const }
        })
        const first = operations[p.operations.indexOf(pending)]
        if (commit({ operations }, describe(first), true)) highlight(first)
      },
      p.operations.length > 20 ? 160 : 560,
    )
    return () => clearTimeout(timer)
  }, [running, p, pending])
  const [review, setReview] = useState<{ source: Project; value: ReturnType<typeof reviewPlan> }>()
  const [stickers, setStickers] = useState<{
    source: Project
    next: Project
    steps: Operation[]
    accept: () => void
    release: () => void
  }>()
  useEffect(() => {
    if (stickers && stickers.source !== editor.lockedProject) setStickers(undefined)
    return () => stickers?.release()
  }, [stickers, editor.lockedProject])
  async function reviewStickers(drafts: Operation[], text: string, id: number) {
    if (id !== epoch.current || !editor.isCurrent()) return
    if (!drafts.length || drafts.some((op) => !op.layer?.sticker))
      throw Error('未生成有效贴纸方案，请单独描述贴纸、位置和时间')
    const source = editor.lockedProject
    clock.pause()
    work('正在准备贴纸预览')
    const imports = stickerImports(api)
    let ready = false
    try {
      const { next, steps } = await stageStickerPlan(source, drafts, imports.load)
      if (id !== epoch.current || !editor.isCurrent()) return
      ready = true
      setStickers({
        source,
        next,
        steps,
        release: imports.release,
        accept() {
          if (!editor.isCurrent() || id !== epoch.current) {
            setStickers(undefined)
            return notify('工程已变化，请重新规划贴纸')
          }
          const { assets, mediaRoles, operations } = next
          if (!commit({ assets, mediaRoles, operations }, '助手贴纸 · ' + steps.length + ' 项')) return
          imports.release(next)
          setStickers(undefined)
          remember(
            text,
            '已应用 ' + steps.length + ' 项贴纸编辑',
            steps.map((o) => o.id),
          )
          type('')
          playback.focusStep(steps[0])
        },
      })
    } finally {
      if (!ready) imports.release()
    }
  }
  const [transcription, setTranscription] = useState<{
    source: Project
    value: ReturnType<typeof reviewSelection>
    accept: () => void
  }>()
  function confirmReview() {
    if (!review || review.value.conflict) return
    setReview(undefined)
    if (p !== review.source) return notify('工程已变化，请重新审阅')
    const { operations, changed } = review.value
    if (changed) {
      if (!commit({ operations }, '重新规划 · ' + changed + ' 项', true)) return
      assistant.reconcile(operations)
    }
    run(true)
  }
  function resume() {
    pause()
    stopBefore.current = undefined
    if (original) toggle()
    if (analysis) {
      if (analysis.kind === 'script') return void loadScript(analysis.language, analysis.range)
      if (analysis.kind === 'silence') return void submit(analysis.prompt, false, analysis)
      return void submit(analysis.brief.prompt, false, analysis)
    }
    if (pending) {
      clock.pause()
      setReview({ source: p, value: reviewPlan(projectFile) })
    }
  }
  async function loadScript(source: Language | 'file', scope?: TranscriptionScope, request?: string) {
    if (!edited.sourceDuration || busy) return
    if (editor.locks.has('caption')) return notify('字幕轨已锁定，请先解锁')
    if (
      scope?.scope !== 'selection' &&
      p.transcript?.length &&
      !window.confirm('重新生成逐字稿会替换之前由逐字稿生成的字幕，手工字幕和剪辑会保留。继续吗？')
    )
      return
    pause()
    clock.pause()
    tab('script')
    const id = epoch.current
    const waiting = analysis?.kind === 'brief' || analysis?.kind === 'silence' ? analysis : undefined
    if (source !== 'file' && !waiting)
      checkpoint({ kind: 'script', language: source, ...(scope && { range: scope }) })
    work(source === 'file' ? '正在导入字幕' : '正在准备转录')
    const off = api.onTranscript((value) => {
      if (id === epoch.current) work(value)
    })
    try {
      const cues = await (source === 'file' ? api.importSrt() : api.transcript(p, source, scope))
      if (id !== epoch.current || !cues) return
      const applyScript = (edit: ReturnType<typeof withTranscript>) => {
        if (id !== epoch.current || !editor.isCurrent()) return notify('工程已变化，请重新识别')
        const action =
          scope?.scope === 'selection' ? '选区重新识别' : source === 'file' ? '导入字幕' : '语音转录与字幕'
        if (!commit(edit, action)) return
        checkpoint(waiting?.kind === 'brief' ? { ...waiting, cues: undefined } : waiting)
        if (source !== 'file') {
          const generated = new Set(cues.map((cue) => cue.id))
          remember(
            request ?? (scope?.scope === 'selection' ? action : '识别字幕'),
            '已生成 ' + cues.length + ' 条字幕',
            edit.operations
              .filter((o) => o.cueId && generated.has(o.cueId) && o.kind === 'caption')
              .map((o) => o.id),
          )
        }
        assistant.clearTextSharing()
        notify('已生成 ' + cues.length + ' 条字幕，点击语句定位，勾选后可剪辑')
      }
      if (scope?.scope === 'selection') {
        const value = reviewSelection(p, cues, scope)
        checkpoint(waiting)
        setTranscription({ source: p, value, accept: () => applyScript(value.edit) })
      } else applyScript(withTranscript(p, cues))
    } catch (e) {
      if (id === epoch.current) {
        if (String(e).includes('已取消转录')) checkpoint(waiting)
        report(e)
      }
    } finally {
      off()
      if (id === epoch.current) work('')
    }
  }
  async function prepareBrief(brief: Brief, id: number, prior?: Extract<Analysis, { kind: 'brief' }>) {
    clock.pause()
    tab('script')
    const active: Analysis = { kind: 'brief', brief, sequence: p.sequence, ranges: p.ranges }
    const sameSequence =
      prior &&
      p.ranges === prior.ranges &&
      p.sequence.length === prior.sequence.length &&
      p.sequence.every((s, i) => s === prior.sequence[i])
    if (sameSequence) active.cues = prior.cues
    checkpoint(active)
    let draft = p
    if (!draft.transcript?.length) {
      if (!caps.asr) throw Error('这条指令需要逐字稿，请导入 SRT 或配置语音识别')
      work('正在准备转录')
      const off = api.onTranscript((value) => {
        if (id === epoch.current) work(value)
      })
      try {
        const cues = active.cues ?? (await api.transcript(p, brief.language))
        if (id !== epoch.current) return
        checkpoint({ ...active, cues })
        draft = brief.captions ? { ...p, ...withTranscript(p, cues) } : { ...p, transcript: cues }
      } finally {
        off()
      }
    } else if (brief.captions) {
      // A previous rough cut can have a transcript but no captions. Keep user edits intact.
      const linked = new Set(draft.operations.filter((o) => o.kind === 'caption').map((o) => o.cueId))
      const missing = draft.transcript.filter((cue) => !linked.has(cue.id))
      if (missing.length) draft = { ...draft, operations: [...draft.operations, ...captionOps(missing)] }
    }
    let gaps: Operation[] = []
    if (brief.silence) {
      work('正在分析静音')
      gaps = await scanSilence(draft, id)
      if (id !== epoch.current) return
    }
    let choice
    if (model) {
      work('正在由模型挑选粗剪内容')
      const request = briefRequest(draft, brief)
      const result = await api.intelligence('brief', request.payload)
      if (id !== epoch.current) return
      choice = request.decode(result)
    }
    const { operations: rawSteps, warnings } = roughCut(draft, brief, gaps, choice)
    const turnId = crypto.randomUUID()
    const steps = markPlan(rawSteps, turnId)
    const operations = draft.operations.slice()
    const queue = operations.findIndex((o) => o.status === 'pending')
    operations.splice(queue < 0 ? operations.length : queue, 0, ...steps)
    stopBefore.current = pending?.id
    const ratio = brief.ratio ?? p.ratio
    if (draft !== p || steps.length || ratio !== p.ratio) {
      const next = { ...draft, ratio, operations }
      checkProject(next)
      if (!commit(next, '粗剪计划 · ' + brief.seconds + ' 秒', true)) return
      type('')
      if (steps.length) run(true)
    }
    const planned = compile({
      ...draft,
      operations: [...draft.operations, ...steps.map((op) => ({ ...op, status: 'applied' as const }))],
    })
    checkpoint(undefined)
    const summary = ['按完整语句粗剪 · 预计 ' + planned.duration.toFixed(1) + ' 秒', ...warnings].join('。')
    const previous = new Set(p.operations.map((o) => o.id))
    remember(
      brief.prompt,
      summary,
      operations.filter((o) => !previous.has(o.id)).map((o) => o.id),
      turnId,
    )
    notify(summary)
  }
  async function scanSilence(project: Project, id: number) {
    const off = api.onTranscript((value) => {
      if (epoch.current === id) work(value)
    })
    try {
      return await api.silence(project)
    } finally {
      off()
    }
  }
  async function submit(raw = prompt, quick = false, resumed?: Analysis) {
    const text = raw.trim()
    if (!text) return
    if (text.length > 2000) return notify('请将指令缩短到 2000 个字符以内')
    if (/^(不对[，, ]*)?撤销(上一步)?[。！!]*$/.test(text)) {
      type('')
      return undo?.()
    }
    if (/^(暂停|停一下|停止)(剪辑)?[。！!]*$/.test(text)) {
      type('')
      return pause()
    }
    if (/^继续(剪辑|执行)?[。！!]*$/.test(text)) {
      type('')
      return resume()
    }
    if (!resumed) {
      try {
        const launch = skillCommand(text)
        if (launch) {
          type('')
          return openSkill(launch)
        }
      } catch (e) {
        return report(e)
      }
    }
    if (!edited.duration || (original && !resumed)) return notify('请先在成片模式添加视频')
    pause()
    const id = epoch.current
    const selection = range ? { ...(selected ?? t.clips[0]), start: range[0], end: range[1] } : selected
    const { reference, previous } = assistant.takeContext()
    try {
      let ops: Operation[]
      if (!resumed) {
        const referenceId = reference?.ids.length === 1 ? reference.ids[0] : undefined
        const activeId = playback.layer?.layer.sticker
          ? playback.layer.id
          : p.operations.find((o) => o.id === referenceId && o.status === 'applied' && o.layer?.sticker)?.id
        if (looksLikeStickerCommand(text, activeId)) {
          const source = editor.lockedProject
          if (model) {
            work('正在规划贴纸')
            ops = await api.plan(text, source, clock.time, selection, includeText, previous, activeId)
          } else {
            const request = localStickerCommands(text, source, t, clock.time, selection, activeId)
            if (!request) throw Error('请说明贴纸和时间，例如“第 2 到 5 秒右上角放一个跳动的爱心”')
            ops = stickerPlan(source, t, request, text)
          }
          return await reviewStickers(ops, text, id)
        }
        const update = followUp(text, p, reference?.ids ?? [], model)
        if (update) {
          const target = new Set(update.ids)
          const captions = new Map(
            update.operations
              .filter((o) => target.has(o.id) && o.kind === 'caption' && o.cueId)
              .map((o) => [o.cueId, o]),
          )
          const prior = new Map(p.operations.filter((o) => target.has(o.id)).map((o) => [o.id, o]))
          const transcript = captions.size
            ? p.transcript
                ?.map((cue) => {
                  const change = captions.get(cue.id)
                  return change ? syncCaption(cue, prior.get(change.id), change) : cue
                })
                .sort((a, b) => a.start - b.start)
            : p.transcript
          const change = { operations: update.operations, transcript }
          checkProject({ ...p, ...change })
          if (!commit(change, '追问 · ' + update.message)) return
          remember(text, update.message, update.ids)
          type('')
          return notify(update.message)
        }
      }
      const simple = text.replace(/[。！!，, ]/g, '')
      if (
        /^(?:请|帮我|请帮我)?(?:把|将)?(?:当前|这句|这条|这个)(?:话|字幕|文字)?(?:放大|设为重点字幕|居中弹入|加上动画)(?:显示)?(?:在画面中间|在中间|居中)?$/.test(
          simple,
        )
      ) {
        const cue = t.captions.findLast((c) => clock.time >= c.start && clock.time < c.end)
        const target = p.operations.find((o) => o.id === cue?.id)
        if (!target) return notify('请先将播放头移到需要强调的字幕上')
        type('')
        if (apply({ ...target, emphasis: true })) remember(text, '已设为重点字幕', [target.id])
        return
      }
      const brief = resumed?.kind === 'brief' ? resumed.brief : parseBrief(text)
      if (brief) {
        await prepareBrief(brief, id, resumed?.kind === 'brief' ? resumed : undefined)
        return
      }
      const correction = correctPlan(text, p)
      if (correction) {
        const notes = [correction.message]
        const waiting = analysis?.kind === 'brief' ? analysis : undefined
        const omit =
          waiting &&
          correction.omitTransitions &&
          !waiting.brief.omitTransitions &&
          (waiting.brief.fade || waiting.brief.effects?.some((effect) => effect.includes('转场')))
        const mood = waiting?.brief.music && correction.musicMood
        if (correction.changed && !commit({ operations: correction.operations }, '调整剪辑计划')) return
        if (waiting && (omit || mood)) {
          const brief = { ...waiting.brief }
          if (omit) {
            brief.omitTransitions = true
            notes.push('后续粗剪已取消转场')
          }
          if (mood) {
            brief.musicMood = mood
            notes.push('后续粗剪将匹配' + mood + '配乐')
          }
          checkpoint({ ...waiting, brief })
        }
        if (correction.changed || omit || mood) {
          remember(
            text,
            notes.join('。'),
            correction.operations.filter((o, i) => o !== p.operations[i]).map((o) => o.id),
          )
          type('')
        }
        return notify(notes.join('。'))
      }
      if (/^(?:帮我|请)?(?:生成|添加|自动生成|识别)?(?:中文|英文|自动)?(?:字幕|逐字稿|转录)$/.test(simple)) {
        type('')
        if (!caps.asr) {
          tab('script')
          return notify('请先配置语音识别，或导入字幕文件')
        }
        return await loadScript(
          simple.includes('中文') ? 'zh' : simple.includes('英文') ? 'en' : 'auto',
          undefined,
          text,
        )
      }
      const isHighlight = /^(?:提取重点|提取精华|保留重点|精简到)(?:[0-9]+秒)?$/.test(simple)
      if (isHighlight || /^(?:查找|检查|删除|去掉|查)(?:口误|口头禅|重复句)$/.test(simple)) {
        type('')
        tab('script')
        if (!p.transcript?.length) return notify('请先识别字幕或导入逐字稿')
        suggest({
          type: isHighlight ? 'highlights' : 'fillers',
          seconds: Number(simple.match(/[0-9]+/)?.[0]) || 60,
        })
        return
      }
      const kind = /^(?:添加|自动|智能|加入)?(?:过黑)?转场$/.test(simple)
        ? 'fade'
        : /^(?:添加|自动|智能|渐进|缓慢)?推镜$/.test(simple)
          ? 'motion'
          : isOverlayRequest(simple)
            ? 'overlay'
            : /^(自动配乐|智能配乐|匹配.{0,10}(配乐|音乐)|添加(轻快|舒缓|安静|动感)的?(背景音乐|配乐))$/.test(
                  simple,
                )
              ? 'music'
              : null
      const turnId = crypto.randomUUID()
      if (kind && !model) ops = markPlan(finishingOps(p, t, kind, text), turnId)
      else if (silenceRequest.test(text)) {
        work('正在分析静音')
        checkpoint({ kind: 'silence', prompt: text })
        ops = (await scanSilence(p, id)).filter((o) => outputSpan(edited, o.start, o.end).duration > 0.04)
      } else if (model) {
        work('正在规划剪辑')
        ops = await api.plan(
          text,
          editor.lockedProject,
          clock.time,
          selection,
          includeText,
          previous,
          playback.layer?.layer.sticker ? playback.layer.id : undefined,
        )
        if (ops.some((o) => o.layer?.sticker)) return await reviewStickers(ops, text, id)
      } else ops = parseCommands(text, p, clock.time, selection)
      if (id !== epoch.current) return
      if (!ops.length) {
        if (silenceRequest.test(text)) checkpoint(undefined)
        return notify('没有找到需要移除的静音段')
      }
      validateAll(ops, p)
      if (edited.music.some((m) => m.detached) || edited.overlays?.some((o) => o.layer)) {
        // Fail incompatible requests before inserting them into the undo history or assistant queue.
        compile({
          ...p,
          operations: [...p.operations, ...ops.map((o) => ({ ...o, status: 'applied' as const }))],
        })
      }
      const queue = p.operations.findIndex((o) => o.status === 'pending')
      stopBefore.current = pending?.id
      const operations = p.operations.slice()
      operations.splice(queue < 0 ? operations.length : queue, 0, ...ops)
      if (!commit({ operations }, '生成 ' + ops.length + ' 条指令', true)) return
      if (silenceRequest.test(text)) checkpoint(undefined)
      remember(
        text,
        ops.length === 1 ? '已生成 · ' + describe(ops[0]) : '生成了 ' + ops.length + ' 条剪辑指令',
        ops.map((o) => o.id),
        turnId,
      )
      if (!quick) type('')
      run(true)
    } catch (e) {
      if (id === epoch.current) {
        if (String(e).includes('已取消转录')) checkpoint(undefined)
        report(e)
      }
    } finally {
      if (id === epoch.current) work('')
    }
  }

  return {
    submit,
    resume,
    loadScript,
    stickerReview:
      stickers?.source === editor.lockedProject
        ? {
            project: stickers.source,
            next: stickers.next,
            steps: stickers.steps,
            accept: stickers.accept,
            close: () => setStickers(undefined),
          }
        : undefined,
    transcriptionReview:
      transcription?.source === p
        ? {
            value: transcription.value,
            accept: () => {
              setTranscription(undefined)
              transcription.accept()
            },
            close: () => setTranscription(undefined),
          }
        : undefined,
    review: review?.source === p ? review.value : undefined,
    confirmReview,
    closeReview: () => setReview(undefined),
  }
}
