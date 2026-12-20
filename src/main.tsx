import { trackingOperations, trackingSession, type TrackingSession } from './core/trackingEdit'
import { gradeRanges, gradeTargets } from './core/gradeEdit'
import type { GradeSession } from './ui/GradeStudio'
import { reframeRange, setClipReframe } from './core/reframe'
import { applyMix } from './core/mixEdit'
import { useHandsFree } from './ui/useHandsFree'
import { lazy, Suspense, useEffect, useState } from 'react'
import { appendScene } from './core/scenes'
import { createRoot } from 'react-dom/client'
import {
  ArrowUpFromLine,
  AudioLines,
  Wrench,
  Settings,
  FilePlus2,
  FolderOpen,
  History,
  HelpCircle,
  Loader,
  Pencil,
  Save,
  X,
} from 'lucide-react'
import { frameTime, stepFrame } from './core/editClock'
import type { Asset, Clip, Operation } from './core/types'
import type { Capability } from './core/bridge'
import { changeEdge } from './core/extendTrim'
import { moveSelection } from './core/groupEditing'
import { insertClip, moveClip, type Arrangement } from './core/rearrange'
import { isLayer, layerSpan, newLayer, placeLayer, splitLayer, type LayerOp } from './core/layerEditing'
import { appendMedia } from './core/sequence'
import {
  outputSpan,
  clipAt,
  compile,
  toSource,
  validate,
  validateAll,
  validateOutputCuts,
} from './core/timeline'
import { describe, Icon } from './ui/common'
import { Assistant } from './ui/Assistant'
import { syncCaption } from './core/bilingual'
const Variants = lazy(() => import('./ui/Variants'))
const Recent = lazy(() => import('./ui/Recent').then((m) => ({ default: m.Recent })))
import { useEditorProject } from './ui/useEditorProject'
import { useTimelineClipboard } from './ui/useTimelineClipboard'
import { offlineActions } from './ui/offlineActions'
import { useBrandLibrary } from './ui/useBrandLibrary'
import { useProjectFiles } from './ui/useProjectFiles'
import { useAssistantActivity } from './ui/useAssistantActivity'
import { useAssistantSession } from './ui/useAssistantSession'
import { useAssistantCommands, type Suggestion } from './ui/useAssistantCommands'
import { applyCaptionStyle, type CaptionScope } from './core/captionStyle'
import { defaultVideo, retainRoles } from './core/mediaRoles'
import { Library, type LibraryPage } from './ui/Library'
import { stickerPlacement } from './ui/stickerPlacement'
import { stickerFilename } from './core/stickerCatalog'
import { Preview } from './ui/Preview'
import { Tracks, type Range } from './ui/Tracks'
import type { SkillLaunch } from './ui/SkillPanel'
import { editorTools } from './core/skills/editorTools'
import { placeResult } from './core/skills/placement'
import { effectDraft } from './core/effects'
import { QueueControls } from './ui/ExportQueue'
import './ui/style.css'

const api = window.cutflow
const loadDialogs = () => import('./ui/Dialogs')
const StickerPlanReview = lazy(() => import('./ui/StickerPlanReview'))
const TrackingEditor = lazy(() => import('./ui/TrackingEditor').then((m) => ({ default: m.TrackingEditor })))
const ReframeEditor = lazy(() => import('./ui/ReframeEditor').then((m) => ({ default: m.ReframeEditor })))
const Edit = lazy(() => loadDialogs().then((m) => ({ default: m.Edit })))
const Delivery = lazy(() => loadDialogs().then((m) => ({ default: m.Delivery })))
const Proof = lazy(() => loadDialogs().then((m) => ({ default: m.Proof })))
const Help = lazy(() => loadDialogs().then((m) => ({ default: m.Help })))
const TranscriptionReview = lazy(() =>
  import('./ui/TranscriptionReview').then((m) => ({ default: m.TranscriptionReview })),
)
const Transcript = lazy(() => import('./ui/Transcript').then((m) => ({ default: m.Transcript })))
const Speakers = lazy(() => import('./ui/Speakers').then((m) => ({ default: m.Speakers })))
const Bilingual = lazy(() => import('./ui/Bilingual').then((m) => ({ default: m.Bilingual })))
const SkillPanel = lazy(() => import('./ui/SkillPanel').then((m) => ({ default: m.SkillPanel })))
const PlanReview = lazy(() => import('./ui/PlanReview').then((m) => ({ default: m.PlanReview })))
const ProposalReview = lazy(() => import('./ui/ProposalReview'))
const LayerInspector = lazy(() => import('./ui/LayerInspector').then((m) => ({ default: m.LayerInspector })))
const StickerPanel = lazy(() => import('./ui/StickerPanel'))
const MediaSearch = lazy(() => import('./ui/MediaSearch').then((m) => ({ default: m.MediaSearch })))
const CreativeStudio = lazy(() => import('./ui/CreativeStudio').then((m) => ({ default: m.CreativeStudio })))
const SettingsCenter = lazy(() => import('./ui/SettingsCenter').then((m) => ({ default: m.SettingsCenter })))
const MixerPanel = lazy(() => import('./ui/Mixer').then((m) => ({ default: m.MixerPanel })))
const GradeStudio = lazy(() => import('./ui/GradeStudio').then((m) => ({ default: m.GradeStudio })))
const EffectPanel = lazy(() => import('./ui/EffectPanel').then((m) => ({ default: m.EffectPanel })))

function App() {
  const [page, setPage] = useState<LibraryPage>('assets')
  const [suggestion, suggest] = useState<Suggestion>()
  const [dialog, show] = useState<
    | 'export'
    | 'recent'
    | 'help'
    | 'creative'
    | 'settings'
    | 'proof'
    | 'nearby'
    | 'mix'
    | 'grade'
    | 'reframe'
    | 'tracking'
    | 'queue'
    | 'quality'
    | 'speakers'
    | 'proposal'
    | 'bilingual'
    | 'media-search'
    | 'scenes'
    | 'skills'
    | Operation
  >()
  const [tracking, setTracking] = useState<TrackingSession>()
  const [searchQuery, setSearchQuery] = useState('')
  const [grading, setGrading] = useState<GradeSession>()
  const [reframeShot, setReframeShot] = useState<Clip>()
  const [skill, setSkill] = useState<SkillLaunch>({ tool: 'freeze' })
  const [reviewTarget, setReviewTarget] = useState<string>()
  const [deliveryTool, setDeliveryTool] = useState<string>()
  const [speakerSelection, setSpeakerSelection] = useState<string[]>([])
  const [proofBands, setProofBands] = useState<import('./core/nearby').ReadyBand[]>([])
  const [exporting, setExporting] = useState(false)
  const [caps, setCaps] = useState<Capability>({ llm: null, asr: null })
  const [dragging, setDragging] = useState(false)
  const [toast, notify] = useState('')
  const [renaming, rename] = useState(false)
  function report(e: unknown) {
    notify(
      String(e instanceof Error ? e.message : e)
        .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        .slice(0, 320),
    )
  }

  const activity = useAssistantActivity(api, report)
  const { pause, running, busy, listening, speech, isRecording } = activity
  const assistant = useAssistantSession(activity.revokePendingRequest)
  const { analysis, checkpoint } = assistant
  function updateCapabilities(next: Capability) {
    // A saved endpoint can change even when the model name does not.
    // Reset sharing grants on every save and preserve an explicit local mode.
    assistant.controls.setModel(!!next.llm && (!caps.llm || assistant.controls.model))
    setCaps(next)
  }
  const editor = useEditorProject({ api, assistant, pause, report, notify })
  const {
    project: p,
    history,
    edited,
    playback,
    unsaved,
    draftKey,
    backupState,
    commit,
    restore,
    undo,
    redo,
  } = editor
  const {
    clock,
    displayed,
    timeline: t,
    original,
    candidate,
    layer,
    range,
    mark,
    selected,
    select,
    op,
    highlight,
    previewVersion,
    toggle,
    clear,
    seekCue,
    viewStep,
  } = playback
  const {
    strips,
    peaks,
    loading,
    cancelImport,
    importMedia,
    separate,
    newProject,
    save,
    recents,
    showRecents,
    forgetRecent,
  } = useProjectFiles({
    api,
    editor,
    pause,
    notify,
    report,
    openRecent: () => show('recent'),
    onReset(next) {
      clipboard.clear()
      setPage(next)
      suggest(undefined)
    },
  })
  const brand = useBrandLibrary(api, page, importMedia, report)
  const {
    submit,
    resume,
    loadScript,
    review,
    stickerReview,
    transcriptionReview,
    confirmReview,
    closeReview,
  } = useAssistantCommands({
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
  })

  const clipboard = useTimelineClipboard({
    editor,
    pause,
    notify,
    report,
    blocked: !!loading || !!dialog || !!review || !!stickerReview || !!transcriptionReview || dragging,
  })

  function openSkill(launch: SkillLaunch) {
    if (original || candidate || loading) return notify('请先切换到成片模式')
    pause()
    clock.pause()
    setSkill(launch)
    show('skills')
  }
  function launchEditorTool(tool: string) {
    close()
    if (tool === 'insert') return void importMedia('pick')
    if (!edited.duration) return notify('请先在主轨添加视频')
    if (tool === 'scenes') {
      if (!p.assets.some((a) => a.kind === 'video' && !a.still)) return notify('请先导入视频素材')
      tab('assets')
      return show('scenes')
    }
    if (['export', 'waveform', 'batch', 'render'].includes(tool)) {
      setDeliveryTool(tool)
      return show('export')
    }
    if (tool === 'speedramp') return modify('speed')
    if (tool === 'caption') return modify('caption')
    if (tool === 'silence') return void submit('删除静音', true)
    if (tool === 'broll') {
      const start = range?.[0] ?? (clock.time >= edited.duration ? 0 : clock.time)
      const a = defaultVideo(p)
      if (!a) return notify('请先添加可用的画面素材')
      const end = Math.min(range?.[1] ?? start + 3, edited.duration, start + a.duration)
      return show({
        id: crypto.randomUUID(),
        kind: 'overlay',
        status: 'applied',
        assetId: a.id,
        start: toSource(edited, start),
        end: toSource(edited, end, 'left'),
      })
    }
    const effect = editorTools[tool].effect
    if (effect) {
      const start = range ? toSource(edited, range[0]) : (selected?.sourceStart ?? 0)
      const end = range ? toSource(edited, range[1], 'left') : (selected?.sourceEnd ?? edited.sourceDuration)
      show(effectDraft(effect, p, start, end))
    }
  }
  function tab(key: typeof page) {
    if (candidate && key !== 'versions') previewVersion()
    suggest(undefined)
    setPage(key)
  }

  useEffect(() => {
    api.capabilities().then(updateCapabilities).catch(report)
  }, [])
  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => notify(''), 5500)
    return () => clearTimeout(id)
  }, [toast])
  useEffect(() => {
    function confirm(e: BeforeUnloadEvent) {
      if (unsaved || exporting || loading) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', confirm)
    return () => window.removeEventListener('beforeunload', confirm)
  }, [unsaved, exporting, loading])

  function rearrange(action: string, edit: () => Arrangement | null) {
    if (original || candidate || loading || dialog) return
    pause()
    clock.pause()
    try {
      const next = edit()
      if (!next) return
      if (!commit(next.project, action)) return
      playback.selectAfterEdit(next.time)
      if (next.splitText) notify('跨切点的字幕已分段保留原文，请校对文字')
    } catch (e) {
      report(e)
    }
  }
  function add(a: Asset) {
    if (a.kind === 'video') {
      commit(appendMedia(p, [a]), '追加视频')
      clock.tick(edited.duration)
    } else {
      if (!t.duration || original) return notify('请先切换到有视频的成片时间线')
      const start = clock.time >= t.duration ? 0 : clock.time
      show({
        id: crypto.randomUUID(),
        status: 'applied',
        kind: 'music',
        assetId: a.id,
        value: 0.25,
        start: toSource(t, start),
        end: toSource(t, t.duration, 'left'),
      })
      clock.pause()
      pause()
    }
  }
  function locate(a: Asset) {
    const clip = t.clips.find((c) => c.assetId === a.id)
    if (!clip) {
      if (a.kind === 'audio') return add(a)
      if (!p.sequence.includes(a.id) && t.duration && !original) {
        const from = range?.[0] ?? (clock.time >= t.duration ? 0 : clock.time)
        const until = Math.min(t.duration, from + a.duration, range?.[1] ?? from + 3)
        pause()
        clock.pause()
        return show({
          kind: 'overlay',
          assetId: a.id,
          status: 'applied',
          id: crypto.randomUUID(),
          start: toSource(t, from),
          end: toSource(t, until, 'left'),
        })
      }
      return notify('片段已被移除，点击素材上的 + 重新追加')
    }
    clock.pause()
    pause()
    clock.seek(clip.start)
    clear()
    select(clip)
  }
  function openTracking(target?: Operation, at = clock.time) {
    if (loading || candidate || !edited.duration) return
    if (playback.group) return notify('请退出多选后再设置跟踪')
    try {
      const scope = !target && !original ? range : undefined
      let index = scope
        ? clipAt(edited, scope[0])
        : selected && !target && !original
          ? edited.clips.indexOf(selected)
          : clipAt(edited, at)
      if (target) {
        const intersects = (c: Clip) => c.sourceStart < target.end - 1e-8 && c.sourceEnd > target.start + 1e-8
        if (!edited.clips[index] || !intersects(edited.clips[index]))
          index = edited.clips.findIndex(intersects)
      }
      const session = trackingSession(editor.lockedProject, edited, index, target, scope)
      pause()
      clock.pause()
      setTracking(session)
      show('tracking')
    } catch (e) {
      if (dialog) throw e
      report(e)
    }
  }
  function openSearch(query = '') {
    if (loading) return
    clock.pause()
    pause()
    setSearchQuery(query)
    show('media-search')
  }
  function openGrade(op?: Operation) {
    if (loading || candidate || !edited.duration) return
    try {
      const target = op && p.operations.find((o) => o.id === op.id)
      if (op && !target) throw Error('调色效果已改变，请重新选择')
      const scope = !original && !target ? range : undefined
      const group = !original && !target ? playback.group?.clips : undefined
      const index = target
        ? edited.clips.findIndex((c) => c.sourceStart < target.end && c.sourceEnd > target.start)
        : scope
          ? clipAt(edited, scope[0])
          : (group?.[0] ??
            (selected && !original ? edited.clips.indexOf(selected) : clipAt(edited, clock.time)))
      if (!edited.clips[index]) throw Error('请先选择保留在成片中的片段')
      const ranges = target
        ? [{ start: target.start, end: target.end }]
        : scope
          ? [{ start: toSource(edited, scope[0]), end: toSource(edited, scope[1], 'left') }]
          : gradeRanges(edited, [index])
      const [primary] = gradeTargets(editor.lockedProject, edited, ranges, target)
      pause()
      clock.pause()
      setGrading({
        primary,
        index,
        indices: !scope && group?.length ? group : [index],
        fixed: !!target || !!scope,
      })
      show('grade')
    } catch (e) {
      report(e)
    }
  }
  function openReframe(target?: Operation) {
    if (loading || dialog || candidate || !edited.duration) return
    if (playback.group) return notify('请退出多选后调整单个片段')
    if (editor.locks.has('video')) return notify('视频轨已锁定，请先解锁')
    if (target && target.status !== 'applied') return notify('请先应用这条构图指令')
    const scope = !target && !original ? range : undefined
    const index = scope
      ? clipAt(edited, scope[0])
      : target
        ? edited.clips.findIndex((c) => c.opIds.includes(target.id))
        : selected && !original
          ? edited.clips.indexOf(selected)
          : clipAt(edited, clock.time)
    if (scope && index !== clipAt(edited, scope[1], 'left'))
      return notify('选区跨越多个片段，请在同一片段内选择构图范围')
    const clip = edited.clips[index]
    if (!clip) return notify('请先选择保留在成片中的片段')
    if (p.assets.find((a) => a.id === clip.assetId)?.offline) return notify('请先连接离线素材')
    pause()
    clock.pause()
    if (target) playback.focusStep(target)
    setReframeShot(scope ? reframeRange(clip, scope) : clip)
    show('reframe')
  }
  function focus(target: Operation, edit = false, at?: number) {
    if (edit && target.effect === 'grade') return openGrade(target)
    if (edit && target.tracking) return openTracking(target, at)
    if (edit && target.kind === 'reframe') return openReframe(target)
    playback.focusStep(target)
    if (edit && !target.layer) show(target)
  }
  function saveLayer(next: LayerOp, seek?: number, pieces: LayerOp[] = [next], previousId = next.id) {
    if (loading || dialog || original || candidate) return
    pause()
    clock.pause()
    try {
      validateAll(pieces, p)
      const operations = p.operations.slice()
      const index = operations.findIndex((o) => o.id === previousId)
      if (index < 0) operations.push(next)
      else operations.splice(index, 1, ...pieces)
      if (!commit({ operations }, pieces.length > 1 ? '分割叠加画面' : describe(next))) return
      if (seek !== undefined) clock.tick(seek)
      highlight(next)
    } catch (e) {
      report(e)
    }
  }
  const placeSticker =
    !loading && !dialog && !review && !stickerReview && !transcriptionReview
      ? stickerPlacement(editor, importMedia, report, brand.items)
      : undefined
  function overlayAsset(asset: Asset) {
    try {
      const start = range?.[0] ?? (clock.time >= edited.duration - 1e-8 ? 0 : clock.time)
      saveLayer(newLayer(edited, asset, start, range?.[1]), start)
    } catch (e) {
      report(e)
    }
  }
  function moveLayer(target: Operation, start: number, track: number) {
    if (!isLayer(target)) return
    try {
      const asset = p.assets.find((a) => a.id === target.assetId)!
      const { offset, length } = layerSpan(edited, target, asset)
      saveLayer(placeLayer(edited, target, asset, start, length, offset, track), start)
    } catch (e) {
      report(e)
    }
  }
  function divideLayer() {
    if (!layer || layer.status !== 'applied') return
    try {
      const asset = p.assets.find((a) => a.id === layer.assetId)!
      const pieces = splitLayer(edited, layer, asset, frameTime(edited, clock.time))
      saveLayer(pieces[1], clock.time, pieces, layer.id)
    } catch (e) {
      report(e)
    }
  }
  function removeLayer() {
    if (!layer) return
    clock.pause()
    commit({ operations: p.operations.filter((o) => o.id !== layer.id) }, '删除叠加画面')
  }
  function apply(o: Operation, scope: CaptionScope = 'single') {
    try {
      if (o.autoPlan && o.status !== 'disabled') o = { ...o, autoPlan: undefined }
      validate(o, p)
      const previous = p.operations.find((v) => v.id === o.id)
      const operations = applyCaptionStyle(p, o, scope)
      const transcript =
        o.kind === 'caption' && o.cueId
          ? p.transcript
              ?.map((c) => (c.id === o.cueId ? syncCaption(c, previous, o) : c))
              .sort((a, b) => a.start - b.start)
          : p.transcript
      if (!commit({ operations, transcript }, (o.status === 'disabled' ? '停用 · ' : '') + describe(o)))
        return
      highlight(o)
      show(undefined)
      return true
    } catch (e) {
      report(e)
    }
  }
  function trimRange([a, b]: Range) {
    if (original || !t.duration) return
    clock.pause()
    pause()
    if (b - a >= t.duration - 0.001) return notify('请保留至少一段画面，可拖动选择部分片段')
    const cut: Operation = {
      id: crypto.randomUUID(),
      kind: 'cut',
      start: toSource(t, a),
      end: toSource(t, b, 'left'),
      status: 'applied',
    }
    try {
      validateOutputCuts(p, t, [{ start: a, end: b, op: cut }])
      apply(cut)
    } catch (e) {
      report(e)
    }
  }
  function modify(kind: Operation['kind']) {
    if (original || !t.duration) return
    if (playback.group) return notify('请先退出多选，或用「移动所选」调整整组位置')
    if (layer && kind === 'split') return divideLayer()
    if (layer && kind === 'cut') return removeLayer()
    if (kind === 'cut' && range) return trimRange(range)
    const current = selected ?? t.clips[clipAt(t, clock.time)]
    const [a, b] =
      range ??
      (kind === 'caption' ? [clock.time, Math.min(t.duration, clock.time + 3)] : [current.start, current.end])
    // A selected shot still owns its overlap with a neighbouring shot.
    const wholeClip = !range && kind !== 'caption' && kind !== 'split'
    const cutTime = frameTime(t, clock.time)
    const start = wholeClip ? current.sourceStart : toSource(t, kind === 'split' ? cutTime : a)
    const end = wholeClip ? current.sourceEnd : kind === 'split' ? start : toSource(t, b, 'left')
    clock.pause()
    pause()
    if (kind === 'split' && !t.clips.some((c) => cutTime > c.start + 0.001 && cutTime < c.end - 0.001))
      return notify('请将播放头移到片段内部')
    if (kind !== 'split' && end <= start) return notify('请在视频结束前选择范围')
    if (kind === 'effect') {
      const transition = effectDraft('transition', p, range ? start : 0, range ? end : t.sourceDuration)
      // A trial crossfade can move two overlays onto the same track.
      if (!edited.overlays?.some((o) => o.layer)) {
        const test = compile({ ...p, operations: [...p.operations, transition] })
        if (test.transitions?.some((x) => x.id === transition.id)) return show(transition)
      }
      return show(
        effectDraft('color', p, range || selected ? start : 0, range || selected ? end : t.sourceDuration),
      )
    }
    const draft: Operation = { id: crypto.randomUUID(), kind, start, end, status: 'applied' }
    if (kind === 'cut') {
      if (!range && !selected) return notify('先点击片段，或拖动选出要删除的范围')
      if (b - a >= t.duration - 0.001) return notify('请保留至少一段画面，可拖动选择部分片段')
      return apply(draft)
    }
    if (kind === 'split') return apply(draft)
    if (kind === 'speed' || kind === 'volume' || kind === 'zoom') draft.value = current[kind]
    show(draft)
  }
  const hands = useHandsFree({
    asr: caps.asr,
    session: draftKey,
    model: assistant.controls.model,
    blocked:
      !!dialog ||
      !!review ||
      !!stickerReview ||
      !!transcriptionReview ||
      !!loading ||
      !!candidate ||
      original ||
      speech !== undefined,
    interrupt: () => {
      pause()
      clock.pause()
    },
    submit: (text) => {
      assistant.controls.type(text)
      return submit(text)
    },
    report,
  })
  async function start(source: 'pointer' | 'key') {
    if (isRecording() || candidate) return
    hands.stop()
    pause()
    clock.pause()
    if (!caps.asr) return show('help')
    await activity.startRecording(source, caps.asr)
  }
  function finish(source: 'pointer' | 'key') {
    return activity.finishRecording(source, (text) => {
      assistant.controls.type(text)
      return submit(text)
    })
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        dialog ||
        review ||
        stickerReview ||
        transcriptionReview ||
        loading ||
        e.isComposing ||
        e.defaultPrevented ||
        document.querySelector('dialog[open]')
      )
        return
      if (e.key === 'Escape') {
        pause()
        clear()
        return
      }
      if (
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName))
      )
        return
      if (e.ctrlKey || e.metaKey) {
        clipboard.shortcut(e)
        if (e.defaultPrevented) return
        if (e.key.toLowerCase() === 'z') {
          e.preventDefault()
          e.shiftKey ? redo?.() : undo?.()
        }
        if (e.key === 'y') {
          e.preventDefault()
          redo?.()
        }
        if (e.key === 's') {
          e.preventDefault()
          void save()
        }
        if (e.key === 'o') {
          e.preventDefault()
          void importMedia('open')
        }
        return
      }
      if (e.code === 'Space') {
        e.preventDefault()
        if (!e.repeat && !isRecording()) e.altKey ? void start('key') : clock.play()
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        clock.pause()
        const direction = e.key === 'ArrowLeft' ? -1 : 1
        clock.seek(e.shiftKey ? clock.time + direction : stepFrame(t, clock.time, direction))
      }
      if (e.repeat) return
      if (e.key.toLowerCase() === 's') modify('split')
      if (e.key.toLowerCase() === 't') modify('caption')
      if (e.key === 'Backspace' || e.key === 'Delete') modify('cut')
    }
    const keyup = (e: KeyboardEvent) => {
      if (e.code === 'Space') void finish('key')
    }
    const blur = () => {
      if (isRecording()) pause()
    }
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', keyup)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', keyup)
      window.removeEventListener('blur', blur)
    }
  })
  const close = () => show(undefined)
  function help() {
    pause()
    show('help')
  }
  return (
    <main
      onDragOver={(e) => {
        e.preventDefault()
        if (e.dataTransfer.types.includes('application/x-cutflow-asset')) return
        if (e.dataTransfer.types.includes('Files')) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (
          !dialog &&
          e.dataTransfer.files.length &&
          !e.dataTransfer.types.includes('application/x-cutflow-asset')
        ) {
          const files = [...e.dataTransfer.files]
          if (page === 'stickers' && files.some((f) => stickerFilename(f.name)))
            void importMedia({ stickers: files })
          else void importMedia(files)
        }
      }}
    >
      <div className="top">
        <div className="brand">
          <svg viewBox="0 0 32 32" fill="currentColor">
            <path d="M2 7a4 4 0 0 1 4-4h21L14 16h-5l7-7H8v14h9l8-8h5v5L21 29H6a4 4 0 0 1-4-4Z" />
          </svg>
          Cutflow
        </div>
        <i />
        <Icon title="新建工程" onClick={newProject}>
          <FilePlus2 />
        </Icon>
        <Icon title="打开工程 ⌘/Ctrl O" onClick={() => importMedia('open')}>
          <FolderOpen />
        </Icon>
        <Icon title="保存工程 ⌘/Ctrl S" onClick={save}>
          <Save />
        </Icon>
        <Icon title="最近工程与自动保存" onClick={() => void showRecents()}>
          <History />
        </Icon>
        <div className="project-name">
          {renaming ? (
            <input
              autoFocus
              defaultValue={p.name}
              onFocus={(e) => e.target.select()}
              maxLength={70}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') {
                  e.currentTarget.value = p.name
                  rename(false)
                }
              }}
              onBlur={(e) => {
                const name = e.target.value.trim()
                if (name && name !== p.name) commit({ name }, '重命名工程')
                rename(false)
              }}
            />
          ) : (
            <button title="重命名工程" onClick={() => rename(true)}>
              {unsaved && <b />}
              <span>{p.name}</span>
              <Pencil />
            </button>
          )}
        </div>
        <div className="spacer" />
        {unsaved && (
          <small
            className={'backup-status' + (backupState.includes('失败') ? ' failed' : '')}
            title="草稿保存在本机。使用保存工程创建独立文件"
          >
            {backupState}
          </small>
        )}
        <button
          className="skill-open"
          title="智能创作"
          disabled={!!candidate || original || !!loading}
          onClick={() => {
            pause()
            clock.pause()
            show('creative')
          }}
        >
          智能创作
        </button>
        <button
          className="skill-open"
          title="FFmpeg 工具"
          disabled={!!candidate || original || !!loading}
          onClick={() => openSkill({ tool: p.sequence.length ? 'freeze' : 'background' })}
        >
          <Wrench />
          工具
        </button>
        <Icon
          title="混音台"
          disabled={!!candidate || original || !!loading || !edited.duration}
          onClick={() => {
            pause()
            clock.pause()
            show('mix')
          }}
        >
          <AudioLines />
        </Icon>
        <QueueControls
          visible={dialog === 'queue' || dialog === 'quality'}
          quality={dialog === 'quality' ? reviewTarget : undefined}
          close={close}
          open={() => {
            pause()
            clock.pause()
            show('queue')
          }}
        />
        <Icon
          title="设置中心"
          onClick={() => {
            pause()
            clock.pause()
            show('settings')
          }}
        >
          <Settings />
        </Icon>
        <Icon title="快捷键与帮助" onClick={help}>
          <HelpCircle />
        </Icon>
        <button
          className="primary export"
          disabled={!!candidate || !p.sequence.length || !edited.duration}
          onClick={() => {
            pause()
            clock.pause()
            setDeliveryTool(undefined)
            show('export')
          }}
        >
          <ArrowUpFromLine />
          导出
        </button>
      </div>
      <div className="workspace">
        <Library
          offline={offlineActions(api, editor, clipboard.clear, report, notify)}
          brand={brand}
          project={p}
          openSearch={openSearch}
          scenesOpen={dialog === 'scenes'}
          openScenes={() => {
            pause()
            clock.pause()
            show('scenes')
          }}
          closeScenes={close}
          appendScene={
            !original && !candidate
              ? (a, scene) => commit(appendScene(p, a, scene), '追加场景 · ' + a.name)
              : undefined
          }
          pick={() => importMedia('pick')}
          demo={() => importMedia('demo')}
          add={add}
          overlay={!original && !candidate && t.duration ? overlayAsset : undefined}
          locate={locate}
          insert={
            original
              ? undefined
              : (a) => rearrange('插入 · ' + a.name, () => insertClip(p, a.id, { time: clock.time }))
          }
          setRole={
            !candidate && !loading
              ? (a, role) => {
                  const mediaRoles = { ...p.mediaRoles }
                  if (role) mediaRoles[a.id] = role
                  else delete mediaRoles[a.id]
                  commit(
                    { mediaRoles: Object.keys(mediaRoles).length ? mediaRoles : undefined },
                    '修改素材用途 · ' + a.name,
                  )
                }
              : undefined
          }
          remove={(a) => {
            const assets = p.assets.filter((asset) => asset.id !== a.id)
            commit(
              { assets, mediaRoles: retainRoles(p, new Set(assets.map((asset) => asset.id))) },
              '移除素材 · ' + a.name,
            )
            notify('已从素材库移除，原文件已保留。可撤销')
          }}
          tab={tab}
          page={page}
          speech={() => importMedia('speech')}
          extra={() => importMedia('extra')}
          currentId={layer?.assetId ?? selected?.assetId}
        >
          {page === 'stickers' ? (
            <Suspense fallback={<span role="status">打开贴纸…</span>}>
              <StickerPanel
                brand={brand.items}
                assets={p.assets}
                active={layer?.layer.sticker ? layer.assetId : undefined}
                ready={!!edited.duration && !original && !candidate}
                disabled={!!loading}
                place={placeSticker}
                pick={() => importMedia({ stickers: true })}
                video={() => importMedia('pick')}
                toEdit={original ? toggle : undefined}
              />
            </Suspense>
          ) : page === 'script' ? (
            <Suspense fallback={<span role="status">打开逐字稿…</span>}>
              <Transcript
                project={p}
                timeline={edited}
                selection={original || candidate ? undefined : range}
                original={original}
                clock={clock}
                caps={caps}
                busy={busy}
                load={loadScript}
                speakers={(ids) => {
                  pause()
                  clock.pause()
                  setSpeakerSelection(ids)
                  show('speakers')
                }}
                bilingual={() => {
                  pause()
                  clock.pause()
                  show('bilingual')
                }}
                commit={commit}
                notify={notify}
                seek={seekCue}
                edit={(o) => focus(o, true)}
                help={help}
                initial={suggestion}
              />
            </Suspense>
          ) : (
            <Suspense fallback={<span role="status">打开方案…</span>}>
              <Variants
                project={p}
                llm={caps.llm}
                pause={() => {
                  pause()
                  clock.pause()
                }}
                compared={candidate}
                compare={previewVersion}
                commit={commit}
                history={history}
                restore={restore}
              />
            </Suspense>
          )}
        </Library>
        <Preview
          track={() => openTracking()}
          grade={() => openGrade()}
          reframe={() => openReframe()}
          placeSticker={placeSticker}
          activeLayer={layer?.id}
          pickLayer={(id) => {
            const target = p.operations.find((o) => o.id === id)
            if (!isLayer(target) || loading || dialog || original || candidate) return
            pause()
            clock.pause()
            clear()
            highlight(target)
          }}
          transformLayer={(id, pose) => {
            const target = p.operations.find((o) => o.id === id)
            if (isLayer(target)) saveLayer({ ...target, layer: pose })
          }}
          busy={
            !!dialog ||
            !!loading ||
            !!review ||
            !!stickerReview ||
            !!transcriptionReview ||
            dragging ||
            exporting
          }
          onBands={setProofBands}
          proof={(nearby) => {
            clock.pause()
            pause()
            show(nearby ? 'nearby' : 'proof')
          }}
          compared={candidate?.name}
          project={displayed}
          timeline={t}
          clock={clock}
          original={original}
          toggle={toggle}
          setRate={(fps) => commit({ fps: fps === 30 ? undefined : fps }, '工程帧率 · ' + fps + ' fps')}
          setRatio={(ratio) => commit({ ratio }, '更改画面比例')}
          pick={() => importMedia('pick')}
          demo={() => importMedia('demo')}
          error={report}
        />
        {layer && (
          <Suspense fallback={null}>
            <LayerInspector
              key={layer.id}
              op={layer}
              asset={p.assets.find((a) => a.id === layer.assetId)!}
              timeline={edited}
              clock={clock}
              change={saveLayer}
              close={clear}
              remove={removeLayer}
              split={divideLayer}
              follow={() => openTracking(layer)}
              error={report}
            />
          </Suspense>
        )}
        <Assistant
          key={draftKey}
          {...assistant.controls}
          operations={displayed.operations}
          readOnly={!!candidate}
          focused={op}
          focus={candidate ? viewStep : focus}
          toggleGroup={(first) => {
            if (op?.batchId === first.batchId) {
              pause()
              highlight(undefined)
            } else if (candidate) viewStep(first)
            else focus(first)
          }}
          restoreGroup={(batchId) => {
            const operations = p.operations.map((o) =>
              o.kind === 'cut' && o.batchId === batchId ? { ...o, status: 'disabled' as const } : o,
            )
            const result = commit({ operations }, '恢复整批静音')
            if (!result) return
            const hidden = operations.filter(
              (o) =>
                o.kind === 'cut' && o.batchId === batchId && !outputSpan(result, o.start, o.end).duration,
            )
            if (hidden.length) notify('仍有 ' + hidden.length + ' 处停顿被其他裁剪覆盖')
          }}
          toggle={(o) => apply({ ...o, status: o.status === 'applied' ? 'disabled' : 'applied' })}
          remove={(o) => commit({ operations: p.operations.filter((v) => v !== o) }, '移除指令')}
          running={running}
          busy={busy}
          resume={resume}
          pausedTask={
            analysis && !busy && !running
              ? analysis.kind === 'script'
                ? '转录'
                : analysis.kind === 'silence'
                  ? '静音分析'
                  : analysis.cues
                    ? '粗剪 · 已转录'
                    : '粗剪'
              : undefined
          }
          discardTask={() => checkpoint(undefined)}
          pause={pause}
          submit={() => submit()}
          start={start}
          finish={finish}
          hands={hands}
          listening={listening}
          speech={speech}
          caps={caps}
          hasTranscript={!!p.transcript?.length}
          submitQuick={(text) => submit(text, true)}
          reviewProposal={
            p.sequence.length && !loading && !original
              ? () => {
                  hands.stop()
                  pause()
                  clock.pause()
                  show('proposal')
                }
              : undefined
          }
          help={help}
        />
      </div>
      <Tracks
        proofBands={original || candidate ? undefined : proofBands}
        clipboard={clipboard}
        placeSticker={placeSticker}
        project={displayed}
        timeline={t}
        clock={clock}
        original={original}
        op={op}
        selected={selected}
        range={range}
        mark={mark}
        select={(c) => {
          select(c)
          highlight(c?.opIds.length ? p.operations.find((v) => c.opIds.includes(v.id)) : undefined)
        }}
        compared={!!candidate}
        focus={candidate ? viewStep : focus}
        modify={modify}
        trimRange={trimRange}
        locks={editor.locks}
        toggleLock={editor.toggleLock}
        group={playback.group}
        chooseGroup={playback.chooseGroup}
        moveGroup={(items, move) => rearrange('批量移动', () => moveSelection(p, items, move))}
        editEdge={(change) => rearrange(change.roll ? '联动切点' : '向外恢复', () => changeEdge(p, change))}
        notify={notify}
        detach={(clip) => {
          if (!dialog) void separate(clip)
        }}
        moveLayer={moveLayer}
        moveClip={(from, before) => rearrange('移动片段', () => moveClip(p, from, before))}
        insertClip={(id, before) => rearrange('插入素材', () => insertClip(p, id, { before }))}
        batchId={op?.batchId}
        undo={undo}
        redo={redo}
        peaks={peaks}
        strips={strips}
        pause={pause}
      />
      <Suspense
        fallback={
          <div className="overlay" role="status">
            <Loader className="spin" />
            正在打开工具…
          </div>
        }
      >
        {stickerReview && <StickerPlanReview {...stickerReview} />}
        {transcriptionReview && <TranscriptionReview {...transcriptionReview} />}
        {review && (
          <PlanReview value={review} close={closeReview} accept={confirmReview} locate={playback.focusStep} />
        )}
        {dialog === 'proposal' && (
          <ProposalReview
            busy={setExporting}
            project={editor.lockedProject}
            origin={editor.origin}
            locate={playback.focusStep}
            close={() => {
              clear()
              close()
            }}
            commit={commit}
          />
        )}
        {dialog === 'skills' && (
          <SkillPanel
            project={p}
            initial={skill}
            time={clock.time}
            clip={selected ?? edited.clips[clipAt(edited, clock.time)]}
            edit={launchEditorTool}
            close={close}
            busy={setExporting}
            add={(asset, placement, title) => {
              if (!editor.isCurrent()) return '工程已切换，保留文件但未加入素材库。'
              let change: Partial<typeof p>
              let message = ''
              try {
                change = placeResult(
                  p,
                  asset,
                  placement,
                  selected ?? edited.clips[clipAt(edited, clock.time)],
                )
              } catch (e) {
                message = (e as Error).message + '。仅加入素材库。'
                change = { assets: [...p.assets, asset] }
              }
              if (!commit(change, title + ' · ' + asset.name)) return '已保存文件，请手动导入。'
              tab('assets')
              if (placement === 'append' && !message) playback.selectAfterEdit(edited.duration)
              return (
                message ||
                {
                  library: '已加入素材库。',
                  append: '已追加到主轨。',
                  replace: '已替换主轨素材，原片保留在素材库。',
                }[placement]
              )
            }}
          />
        )}
        {dialog === 'recent' && (
          <Recent
            items={recents}
            close={close}
            active={draftKey}
            open={(item) => {
              close()
              void importMedia('open', item)
            }}
            forget={forgetRecent}
          />
        )}
        {dialog === 'bilingual' && (
          <Bilingual
            project={p}
            timeline={edited}
            model={caps.llm}
            close={close}
            commit={commit}
            local={caps.asr === 'local'}
          />
        )}
        {dialog === 'speakers' && (
          <Speakers model={caps.llm} project={p} selection={speakerSelection} close={close} commit={commit} />
        )}

        {dialog === 'media-search' && (
          <MediaSearch
            project={editor.lockedProject}
            timeline={edited}
            initial={searchQuery}
            currentId={layer?.assetId ?? selected?.assetId}
            time={clock.time}
            caps={caps}
            close={close}
            save={
              original || candidate
                ? undefined
                : (edit, action) => {
                    if (!commit(edit.project, action)) throw Error('工程已变化，请重新检查时间线和锁轨状态')
                    playback.selectAfterEdit(edit.time)
                    close()
                    notify(
                      edit.splitText
                        ? '已插入片段，跨切点的字幕已分段，请校对文字'
                        : '已' + action + '，可按 ⌘/Ctrl Z 撤销',
                    )
                  }
            }
          />
        )}
        {dialog === 'creative' && (
          <CreativeStudio
            openSearch={() => openSearch()}
            project={p}
            timeline={edited}
            close={close}
            commit={commit}
          />
        )}
        {dialog === 'settings' && (
          <SettingsCenter
            close={close}
            add={(asset) => {
              if (candidate || loading) return false
              const ok = !!commit({ assets: [...p.assets, asset] }, '导入配音')
              if (ok) tab('assets')
              return ok
            }}
            changed={updateCapabilities}
            cleared={() => {
              if (analysis?.kind === 'brief' && analysis.cues) checkpoint({ ...analysis, cues: undefined })
            }}
          />
        )}
        {dialog === 'help' && (
          <Help
            caps={caps}
            close={close}
            cleared={() => {
              if (analysis?.kind === 'brief' && analysis.cues) checkpoint({ ...analysis, cues: undefined })
            }}
          />
        )}
        {(dialog === 'proof' || dialog === 'nearby') && (
          <Proof
            nearby={dialog === 'nearby'}
            project={displayed}
            timeline={t}
            close={close}
            busy={setExporting}
            time={clock.time}
            selection={original ? undefined : range}
          />
        )}
        {dialog === 'mix' && (
          <MixerPanel
            project={editor.lockedProject}
            timeline={edited}
            clock={clock}
            peaks={peaks}
            selection={range}
            close={close}
            apply={(mixer, shifts) => {
              try {
                const next = applyMix(p, mixer, shifts)
                clock.pause()
                if (commit({ mixer: next.mixer, operations: next.operations }, '调整逐轨混音')) close()
              } catch (error) {
                report(error)
              }
            }}
          />
        )}
        {dialog === 'export' && (
          <Delivery
            initialTool={deliveryTool}
            selection={original ? undefined : range}
            locate={(op) => {
              close()
              focus(op)
            }}
            project={editor.lockedProject}
            timeline={edited}
            close={close}
            busy={setExporting}
            seek={(time) => {
              close()
              playback.clear()
              if (original) playback.toggle()
              clock.seek(time)
            }}
            queued={() => {
              close()
              notify('已加入后台导出队列，可继续剪辑')
            }}
            done={(path, inspect) => {
              if (inspect) {
                setReviewTarget(path)
                show('quality')
              } else close()
              notify('已导出至 ' + path)
            }}
          />
        )}
        {dialog === 'tracking' && tracking && (
          <TrackingEditor
            project={p}
            clip={tracking.clip}
            initial={tracking.initial}
            sticker={tracking.sticker}
            time={clock.time}
            llm={caps.llm}
            close={close}
            save={(draft) => {
              const operations = trackingOperations(p, tracking, draft)
              const item = tracking.target
                ? operations.find((o) => o.id === tracking.target!.id)
                : operations.at(-1)
              if (commit({ operations }, tracking.sticker ? '贴纸跟随' : '跟踪打码')) {
                close()
                if (item) highlight(item)
                clock.tick(Math.max(tracking.clip.start, Math.min(clock.time, tracking.clip.end - 1e-6)))
                if (!tracking.sticker) notify('已应用跟踪，请用合成预览复核遮挡范围')
              }
            }}
          />
        )}
        {dialog === 'grade' && grading && (
          <GradeStudio
            {...grading}
            project={editor.lockedProject}
            timeline={edited}
            time={clock.time}
            close={close}
            save={(operations, item) => {
              if (commit({ operations }, item ? '专业调色' : '移除调色')) {
                close()
                highlight(item)
                notify(item ? '调色已保存，可在「合成预览」中查看动态效果' : '已移除调色')
              }
            }}
          />
        )}
        {dialog === 'reframe' && reframeShot && (
          <ReframeEditor
            project={p}
            clip={reframeShot}
            selection={!!range}
            time={clock.time}
            llm={caps.llm}
            close={close}
            save={(value, portrait) => {
              const operations = setClipReframe(p, reframeShot, value)
              const ratio = portrait ? '9:16' : p.ratio
              if (commit({ operations, ratio }, value ? '调整竖版构图' : '移除竖版构图')) {
                close()
                if (value && ratio !== '9:16') notify('已保存构图，切换至 9:16 或导出竖版模板即可查看')
              }
            }}
          />
        )}
        {typeof dialog === 'object' && dialog.kind === 'effect' && (
          <EffectPanel
            openGrade={() => openGrade()}
            track={openTracking}
            project={p}
            op={dialog}
            close={close}
            apply={apply}
            selection={
              range
                ? [toSource(t, range[0]), toSource(t, range[1], 'left')]
                : selected
                  ? [selected.sourceStart, selected.sourceEnd]
                  : undefined
            }
            time={toSource(t, clock.time)}
          />
        )}
        {typeof dialog === 'object' && dialog.kind !== 'effect' && (
          <Edit
            project={p}
            op={dialog}
            exists={p.operations.some((o) => o.id === dialog.id)}
            close={close}
            apply={apply}
          />
        )}
      </Suspense>
      {loading && (
        <div className="overlay">
          <Loader className="spin" />
          {loading}
          <button className="secondary" onClick={cancelImport}>
            取消
          </button>
        </div>
      )}
      {dragging && <div className="overlay dropping">松开以导入素材</div>}
      {toast && (
        <div role="status" className="toast">
          {toast}
          <Icon title="关闭提示" onClick={() => notify('')}>
            <X />
          </Icon>
        </div>
      )}
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
