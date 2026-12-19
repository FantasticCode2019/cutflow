import { useEffect, useMemo, useRef, useState } from 'react'
import { appendScene } from './core/scenes'
import { createRoot } from 'react-dom/client'
import {
  ArrowUpFromLine,
  FilePlus2,
  FolderOpen,
  History,
  HelpCircle,
  Loader,
  Pencil,
  Save,
  X,
} from 'lucide-react'
import type { Asset, Clip, Operation, Project, Cue, Variant } from './core/types'
import type { Capability, RecentFile } from './core/bridge'
import { priorSteps, type Entry } from './core/history'
import { captionOps } from './core/transcript'
import { insertClip, moveClip, type Arrangement } from './core/rearrange'
import { checkDetach, detachAudio } from './core/detach'
import { isLayer, layerSpan, newLayer, placeLayer, splitLayer, type LayerOp } from './core/layerEditing'
import { appendMedia } from './core/sequence'
import { blank, sample, checkProject, checkAssetCount, editSnapshot } from './core/document'
import {
  outputSpan,
  clipAt,
  compile,
  toOutput,
  toSource,
  validate,
  validateAll,
  validateOutputCuts,
} from './core/timeline'
import { parseCommands, correctPlan } from './core/commands'
import {
  addTurn,
  recentPrompts,
  reconcileTurns,
  resumeAnalysis,
  sessionFor,
  silenceRequest,
  type Analysis,
  type Turn,
} from './core/assistantSession'
import { followUp } from './core/followUp'
import { markPlan, replan } from './core/replan'
import { record } from './ui/recorder'
import { describe, Icon, Transport } from './ui/common'
import { Assistant } from './ui/Assistant'
import { Transcript, type Language } from './ui/Transcript'
import { Speakers } from './ui/Speakers'
import { Bilingual } from './ui/Bilingual'
import { syncCaption } from './core/bilingual'
import Variants from './ui/Variants'
import { withTranscript } from './core/scriptEdits'
import { parseBrief, roughCut, type Brief } from './core/roughCut'
import { finishingOps, isOverlayRequest } from './core/finishing'
import { Recent } from './ui/Recent'
import { Library } from './ui/Library'
import { LayerInspector } from './ui/LayerInspector'
import { Preview } from './ui/Preview'
import { Tracks, type Range } from './ui/Tracks'
import { EffectPanel } from './ui/EffectPanel'
import { effectDraft } from './core/effects'
import { Edit, Delivery, Help, Proof } from './ui/Dialogs'
import { QueueControls } from './ui/ExportQueue'
import './ui/style.css'

const api = window.cutflow

function App() {
  const [history, setHistory] = useState<Entry[]>(() => [{ project: blank(), action: '新建工程' }])
  const [future, setFuture] = useState<Entry[]>([])
  const [clock] = useState(() => new Transport())
  const [strips, setStrips] = useState(new Map<string, string>())
  const [peaks, setPeaks] = useState(new Map<string, number[]>())
  const p = history.at(-1)!.project
  const [clean, saved] = useState(p)
  const [original, setOriginal] = useState(false)
  const [candidate, showVariant] = useState<Variant>()
  const [page, setPage] = useState<'assets' | 'script' | 'versions'>('assets')
  const [includeText, share] = useState(false)
  const [suggestion, suggest] = useState<{ type: 'fillers' | 'highlights'; seconds?: number }>()
  const displayed = useMemo(() => (candidate ? { ...p, ...editSnapshot(candidate) } : p), [candidate, p])
  function compare(value: boolean) {
    showVariant(undefined)
    setOriginal(value)
  }
  function previewVersion(v?: Variant) {
    pause()
    clear()
    clock.pause()
    const next = v ? compile({ ...p, ...editSnapshot(v) }) : edited
    clock.tick(toOutput(next, toSource(t, clock.time)))
    setOriginal(!!v)
    showVariant(v)
  }
  function tab(key: typeof page) {
    if (candidate && key !== 'versions') previewVersion()
    suggest(undefined)
    setPage(key)
  }
  const edited = useMemo(() => compile(p), [p])
  const t = useMemo(
    () => (candidate ? compile(displayed) : original ? compile({ ...p, operations: [] }) : edited),
    [candidate, displayed, edited, original],
  )
  const [range, mark] = useState<Range>()
  const [selected, select] = useState<Clip>()
  const [op, highlight] = useState<Operation>()
  const layer = !original && !candidate && isLayer(op) ? op : undefined
  const [dialog, show] = useState<
    'export' | 'recent' | 'help' | 'proof' | 'queue' | 'speakers' | 'bilingual' | 'scenes' | Operation
  >()
  const [speakerSelection, setSpeakerSelection] = useState<string[]>([])
  const [exporting, setExporting] = useState(false)
  const [running, run] = useState(false)
  const [busy, work] = useState('')
  const [analysis, checkpoint] = useState<Analysis>()
  const [turns, setTurns] = useState<Turn[]>([])
  const [anchor, pin] = useState<string>()
  const [includeHistory, shareHistory] = useState(false)
  const [savedSession, setSavedSession] = useState<string>()
  const session = useMemo(() => sessionFor(turns, analysis), [turns, analysis])
  const sessionKey = useMemo(() => JSON.stringify(session), [session])
  const projectFile = useMemo(() => (session ? { ...p, assistant: session } : p), [p, session])
  function remember(text: string, reply: string, ids: string[], id?: string) {
    setTurns((previous) => addTurn(previous, text, reply, ids, id))
    pin(undefined)
    shareHistory(false)
  }
  const [loading, load] = useState('')
  const [caps, setCaps] = useState<Capability>({ llm: null, asr: null })
  const [model, setModel] = useState(false)
  const [prompt, type] = useState('')
  const [listening, setListening] = useState<number>()
  const [speech, setSpeech] = useState<string>()
  const [dragging, setDragging] = useState(false)
  const [toast, notify] = useState('')
  const [renaming, rename] = useState(false)
  // A correction should not implicitly resume a plan the user paused.
  const stopBefore = useRef<string | undefined>(undefined)
  const recorder = useRef<Awaited<ReturnType<typeof record>> | null>(null)
  const epoch = useRef(0),
    importId = useRef(0),
    voice = useRef<'pointer' | 'key' | null>(null),
    revision = useRef(0)
  const unsaved = clean !== p || savedSession !== sessionKey
  const [recents, setRecents] = useState<RecentFile[]>([])
  const [draftKey, setDraftKey] = useState<string>(() => crypto.randomUUID())
  const [backupState, setBackupState] = useState('')
  const firstEdit = useRef(0)
  async function showRecents(startup = false) {
    try {
      const items = await api.recent()
      setRecents(items)
      if (!startup || (items.some((item) => item.draft) && !importId.current && !revision.current)) {
        clock.pause()
        pause()
        show('recent')
      }
    } catch (e) {
      report(e)
    }
  }
  useEffect(() => {
    void showRecents(true)
  }, [])
  useEffect(() => {
    if (!unsaved) {
      firstEdit.current = 0
      setBackupState('')
      void api.forget(draftKey).catch(report)
      return
    }
    let active = true
    firstEdit.current ||= Date.now()
    setBackupState('待自动保存')
    const timer = setTimeout(
      () => {
        firstEdit.current = 0
        api.backup(draftKey, projectFile, priorSteps(history)).then(
          () => {
            if (active) setBackupState('已自动保存')
          },
          (e) => {
            if (active) {
              setBackupState('自动保存失败')
              report(e)
            }
          },
        )
      },
      Math.max(0, Math.min(1200, firstEdit.current + 5000 - Date.now())),
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [draftKey, projectFile, unsaved, history])
  function report(e: unknown) {
    notify(
      String(e instanceof Error ? e.message : e)
        .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        .slice(0, 320),
    )
  }
  useEffect(() => {
    api.capabilities().then(setCaps).catch(report)
    const stop = api.onPeaks((a) => setPeaks((prev) => new Map(prev).set(a.id, a.peaks)))
    const end = api.onStrip((a) => setStrips((prev) => new Map(prev).set(a.id, a.strip)))
    return () => {
      stop()
      end()
    }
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

  function pause() {
    epoch.current++
    if (busy) api.cancel('assistant')
    voice.current = null
    recorder.current?.cancel()
    recorder.current = null
    setListening(undefined)
    setSpeech(undefined)
    run(false)
    work('')
  }
  function clear() {
    mark(undefined)
    select(undefined)
    highlight(undefined)
  }
  function reset(next: Project, action: string, recovery?: string, previous: Entry[] = [], relinked = false) {
    const restored = resumeAnalysis(next)
    const turns = next.assistant?.turns ?? []
    // Conversation is project-level. Undo rows, named cuts and portable
    // exports contain only the edit, never a copy of the chat or checkpoint.
    const { assistant, ...edit } = next
    if (unsaved && recovery !== draftKey) void api.forget(draftKey).catch(report)
    firstEdit.current = 0
    setDraftKey(recovery ?? crypto.randomUUID())
    checkpoint(restored)
    setTurns(turns)
    pin(undefined)
    shareHistory(false)
    setSavedSession(JSON.stringify(sessionFor(turns, restored)))
    pause()
    clear()
    clock.pause()
    clock.tick(0)
    compare(false)
    notify('')
    const active = new Set(next.assets.map((a) => a.id))
    api.retain([...active])
    setStrips((current) => new Map([...current].filter(([id]) => active.has(id))))
    setPeaks((current) => new Map([...current].filter(([id]) => active.has(id))))
    setPage('assets')
    suggest(undefined)
    share(false)
    revision.current = next.revision
    setHistory([...previous, { project: edit, action }])
    saved(recovery || relinked ? blank() : edit)
    if (relinked) notify('已更新素材关联，请保存工程')
    setFuture([])
    type('')
  }
  function position(next: Project) {
    const src = toSource(t, clock.time)
    const nextTimeline = compile(next)
    clock.tick(toOutput(nextTimeline, src))
    compare(false)
    clear()
    return nextTimeline
  }
  function commit(change: Partial<Project>, action: string, automatic = false) {
    if (!automatic) pause()
    const next = { ...p, ...change, revision: revision.current + 1 }
    try {
      const result = position(next)
      revision.current = next.revision
      setHistory([...history.slice(-79), { project: next, action }])
      setFuture([])
      return result
    } catch (e) {
      if (automatic) pause()
      report(e)
    }
  }
  function restore(index: number) {
    pause()
    const prev = index < history.length ? history[index] : future[0]
    if (!prev) return
    position(prev.project)
    if (layer) highlight(prev.project.operations.find((o) => o.id === layer.id && o.layer))
    if (index < history.length) {
      setFuture([...history.slice(index + 1), ...future])
      setHistory(history.slice(0, index + 1))
    } else {
      setHistory([...history, prev])
      setFuture(future.slice(1))
    }
  }
  const undo = !candidate && history.length > 1 ? () => restore(history.length - 2) : undefined
  const redo = !candidate && future.length ? () => restore(history.length) : undefined
  function canReplace() {
    return !unsaved || window.confirm('当前工程还未保存，确定放弃修改吗？')
  }
  function cancelImport() {
    importId.current++
    api.cancel('import')
    load('')
  }
  async function importMedia(
    kind: 'open' | 'demo' | 'pick' | 'speech' | 'extra' | File[],
    recent?: RecentFile,
  ) {
    if (loading || ((kind === 'open' || kind === 'demo' || kind === 'speech') && !canReplace())) return
    const id = ++importId.current
    clock.pause()
    pause()
    load('正在准备素材')
    const stop = api.onStatus((value) => {
      if (id === importId.current) load(value)
    })
    try {
      if (kind === 'open') {
        const doc = await api.open(recent?.key)
        if (doc && id === importId.current)
          reset(
            doc.project,
            recent?.draft ? '恢复自动保存' : '打开工程',
            recent?.draft ? recent.key : undefined,
            doc.history,
            doc.relinked,
          )
        return
      }
      const files = await (kind === 'demo'
        ? api.demo()
        : kind === 'speech'
          ? api.speechSample()
          : kind === 'pick' || kind === 'extra'
            ? api.pick(p.assets.length)
            : api.drop(kind, p.assets.length))
      if (id !== importId.current || !files.length) return
      if (kind === 'demo') {
        reset(sample(files), '示例工程')
        clock.tick(2.2)
        return
      }
      if (kind === 'speech') {
        reset(
          { ...blank(), name: '英文口播 · 示例工程', assets: files, sequence: files.map((a) => a.id) },
          '口播样例',
        )
        setPage('script')
        return
      }
      checkAssetCount(p.assets.length + files.length)
      if (kind === 'extra') {
        commit({ assets: [...p.assets, ...files] }, '导入补充素材')
        notify('素材已加入素材库，可点击「匹配画面」或「自动配乐」')
        return
      }
      const videos = files.filter((a) => a.kind === 'video')
      commit(
        { assets: [...p.assets, ...files], ...appendMedia(p, videos) },
        '导入 ' + files.length + ' 个素材',
      )
      if (!videos.length) notify('点击音频素材，将其添加到播放头所在位置')
    } catch (e) {
      if (id === importId.current) report(e)
    } finally {
      stop()
      if (id === importId.current) load('')
    }
  }
  async function save() {
    pause()
    try {
      if (await api.save(projectFile, priorSteps(history))) {
        saved(p)
        setSavedSession(sessionKey)
        notify('已保存工程')
      }
    } catch (e) {
      report(e)
    }
  }
  const editedPosition = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (editedPosition.current === undefined) return
    const start = editedPosition.current
    editedPosition.current = undefined
    select(edited.clips.find((c) => Math.abs(c.start - start) < 1e-8))
    clock.seek(start)
  }, [edited, clock])
  function rearrange(action: string, edit: () => Arrangement | null) {
    if (original || candidate || loading || dialog) return
    pause()
    clock.pause()
    try {
      const next = edit()
      if (!next) return
      if (!commit(next.project, action)) return
      editedPosition.current = next.time
      if (next.splitText) notify('跨切点的字幕已分段保留原文，请校对文字')
    } catch (e) {
      report(e)
    }
  }
  async function separate(clip: Clip) {
    if (original || candidate || loading || dialog) return
    const id = ++importId.current
    pause()
    clock.pause()
    try {
      const source = checkDetach(p, edited, clip)
      load('正在分离整条原始音频 · 包含已剪掉的部分')
      const audio = await api.extractAudio(source.id, p.assets.length)
      if (id !== importId.current || !audio) return
      const ops = detachAudio(p, edited, clip, audio)
      const next = { ...p, assets: [...p.assets, audio], operations: [...p.operations, ...ops] }
      checkProject(next)
      commit(next, '分离音频 · ' + source.name)
      highlight(ops[1])
      notify('已保存原始音频 · ' + audio.name + '，撤销会保留文件')
    } catch (e) {
      if (id === importId.current) report(e)
    } finally {
      if (id === importId.current) load('')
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
  function toggle() {
    if (candidate) return previewVersion()
    pause()
    clear()
    const next = original ? toOutput(edited, clock.time) : toSource(t, clock.time)
    clock.tick(next)
    compare(!original)
  }
  function viewStep(o: Operation) {
    clock.pause()
    clock.seek(toOutput(t, o.start))
    highlight(o)
  }
  function focus(target: Operation, edit = false) {
    pause()
    clear()
    highlight(target)
    clock.pause()
    const time = toOutput(edited, target.start)
    if (original) {
      clock.tick(time)
      compare(false)
    } else clock.seek(time)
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
      const pieces = splitLayer(edited, layer, asset, clock.time)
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
  function apply(o: Operation) {
    try {
      if (o.autoPlan && o.status !== 'disabled') o = { ...o, autoPlan: undefined }
      validate(o, p)
      const previous = p.operations.find((v) => v.id === o.id)
      const operations = previous ? p.operations.map((v) => (v.id === o.id ? o : v)) : [...p.operations, o]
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
    if (layer && kind === 'split') return divideLayer()
    if (layer && kind === 'cut') return removeLayer()
    if (kind === 'cut' && range) return trimRange(range)
    const current = selected ?? t.clips[clipAt(t, clock.time)]
    const [a, b] =
      range ??
      (kind === 'caption' ? [clock.time, Math.min(t.duration, clock.time + 3)] : [current.start, current.end])
    // A selected shot still owns its overlap with a neighbouring shot.
    const wholeClip = !range && kind !== 'caption' && kind !== 'split'
    const start = wholeClip ? current.sourceStart : toSource(t, kind === 'split' ? clock.time : a)
    const end = wholeClip ? current.sourceEnd : kind === 'split' ? start : toSource(t, b, 'left')
    clock.pause()
    pause()
    if (kind === 'split' && !t.clips.some((c) => clock.time > c.start + 0.001 && clock.time < c.end - 0.001))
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
  function resume() {
    pause()
    stopBefore.current = undefined
    if (original) toggle()
    if (analysis) {
      if (analysis.kind === 'script') return void loadScript(analysis.language)
      if (analysis.kind === 'silence') return void submit(analysis.prompt, false, analysis)
      return void submit(analysis.brief.prompt, false, analysis)
    }
    try {
      if (p.operations.some((o) => o.status === 'pending' && o.autoPlan)) {
        const { operations, changed, messages } = replan(projectFile)
        if (changed) {
          checkProject({ ...p, operations })
          if (!commit({ operations }, '重新规划 · ' + changed + ' 项', true)) return
          setTurns((previous) => reconcileTurns(previous, operations))
        }
        if (changed || messages.length)
          notify(
            [changed ? '按当前剪辑更新了 ' + changed + ' 项后续任务' : '', ...messages]
              .filter(Boolean)
              .join('。'),
          )
      }
      run(true)
    } catch (e) {
      report(e)
    }
  }
  async function loadScript(source: Language | 'file', request?: string) {
    if (!edited.sourceDuration || busy) return
    if (
      p.transcript?.length &&
      !window.confirm('重新生成逐字稿会替换之前由逐字稿生成的字幕，手工字幕和剪辑会保留。继续吗？')
    )
      return
    pause()
    clock.pause()
    tab('script')
    const id = epoch.current
    const waiting = analysis?.kind === 'brief' || analysis?.kind === 'silence' ? analysis : undefined
    if (source !== 'file' && !waiting) checkpoint({ kind: 'script', language: source })
    work(source === 'file' ? '正在导入字幕' : '正在准备转录')
    const off = api.onTranscript((value) => {
      if (id === epoch.current) work(value)
    })
    try {
      const cues = await (source === 'file' ? api.importSrt() : api.transcript(p, source))
      if (id !== epoch.current || !cues) return
      const edit = withTranscript(p, cues)
      if (!commit(edit, source === 'file' ? '导入字幕' : '语音转录与字幕')) return
      checkpoint(waiting?.kind === 'brief' ? { ...waiting, cues: undefined } : waiting)
      if (source !== 'file')
        remember(
          request ?? '识别字幕',
          '已生成 ' + cues.length + ' 条字幕',
          edit.operations.filter((o) => o.cueId && o.kind === 'caption').map((o) => o.id),
        )
      share(false)
      notify('已生成 ' + cues.length + ' 条字幕，点击语句定位，勾选后可剪辑')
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
  function seekCue(c: Cue) {
    pause()
    clear()
    clock.pause()
    const { start: a, end: b } = outputSpan(edited, c.start, c.end)
    const raw = b - a < 0.001
    if (original !== raw) {
      compare(raw)
      clock.tick(raw ? c.start : a)
    } else clock.seek(raw ? c.start : a)
    if (!raw) highlight(p.operations.find((o) => o.cueId === c.id && o.kind === 'caption'))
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
    const { operations: rawSteps, warnings } = roughCut(draft, brief, gaps)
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
    if (!edited.duration || (original && !resumed)) return notify('请先在成片模式添加视频')
    pause()
    const id = epoch.current
    const selection = range ? { ...(selected ?? t.clips[0]), start: range[0], end: range[1] } : selected
    const reference = anchor ? turns.find((t) => t.id === anchor) : turns.at(-1)
    const previous = includeHistory ? recentPrompts(turns, anchor) : undefined
    shareHistory(false)
    try {
      let ops: Operation[]
      if (!resumed) {
        const update = followUp(text, p, reference?.ids ?? [])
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
      if (kind) ops = markPlan(finishingOps(p, t, kind, text), turnId)
      else if (silenceRequest.test(text)) {
        work('正在分析静音')
        checkpoint({ kind: 'silence', prompt: text })
        ops = (await scanSilence(p, id)).filter((o) => outputSpan(edited, o.start, o.end).duration > 0.04)
      } else if (model) {
        work('正在规划剪辑')
        ops = await api.plan(text, p, clock.time, selection, includeText, previous)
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
  async function start(source: 'pointer' | 'key') {
    if (voice.current || candidate) return
    pause()
    clock.pause()
    if (!caps.asr) return show('help')
    const id = epoch.current
    voice.current = source
    setListening(0)
    setSpeech('')
    const fail = (e: unknown) => {
      if (id !== epoch.current) return
      pause()
      report(e)
    }
    try {
      const mic = await record(
        caps.asr === 'local'
          ? {
              recognize: api.previewSpeech,
              update: (text) => {
                if (id === epoch.current && voice.current) setSpeech(text)
              },
              cancel: () => api.cancel('voice-preview'),
            }
          : undefined,
        fail,
      )
      if (id !== epoch.current || !voice.current) mic.cancel()
      else {
        recorder.current = mic
        setListening(performance.now())
      }
    } catch (e) {
      fail(e)
    }
  }
  async function finish(source: 'pointer' | 'key') {
    if (voice.current !== source) return
    voice.current = null
    setListening(undefined)
    const mic = recorder.current
    recorder.current = null
    if (!mic) {
      pause()
      return notify('请等待麦克风就绪后再松开')
    }
    const id = epoch.current
    work('正在识别语音')
    try {
      const data = await mic.stop()
      if (id !== epoch.current) return
      const text = await api.transcribe(data)
      if (id === epoch.current) {
        work('')
        setSpeech(undefined)
        type(text)
        await submit(text)
      }
    } catch (e) {
      if (id === epoch.current) {
        work('')
        setSpeech(undefined)
        report(e)
      }
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (dialog || loading || e.isComposing || e.defaultPrevented) return
      if (e.key === 'Escape') {
        pause()
        clear()
        return
      }
      if (e.target instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return
      if (e.ctrlKey || e.metaKey) {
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
        if (!e.repeat && !voice.current) e.altKey ? void start('key') : clock.play()
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        clock.pause()
        clock.seek(clock.time + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30))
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
      if (voice.current) pause()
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
  function revokePendingRequest() {
    // A microphone callback captures sharing choices at release. Reject
    // late results when a user changes the model or its allowed context.
    if (busy || speech !== undefined) pause()
  }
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
        )
          void importMedia([...e.dataTransfer.files])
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
        <Icon
          title="新建工程"
          onClick={() => {
            if (canReplace()) reset(blank(), '新建工程')
          }}
        >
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
        <QueueControls
          visible={dialog === 'queue'}
          close={close}
          open={() => {
            pause()
            clock.pause()
            show('queue')
          }}
        />
        <Icon title="快捷键与帮助" onClick={help}>
          <HelpCircle />
        </Icon>
        <button
          className="primary export"
          disabled={!!candidate || !p.sequence.length || !edited.duration}
          onClick={() => {
            pause()
            clock.pause()
            show('export')
          }}
        >
          <ArrowUpFromLine />
          导出
        </button>
      </div>
      <div className="workspace">
        <Library
          project={p}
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
          remove={(a) => {
            commit({ assets: p.assets.filter((asset) => asset.id !== a.id) }, '移除素材 · ' + a.name)
            notify('已从素材库移除，原文件已保留。可撤销')
          }}
          tab={tab}
          page={page}
          speech={() => importMedia('speech')}
          extra={() => importMedia('extra')}
          currentId={layer?.assetId ?? selected?.assetId}
        >
          {page === 'script' ? (
            <Transcript
              project={p}
              timeline={edited}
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
          ) : (
            <Variants
              project={p}
              compared={candidate}
              compare={previewVersion}
              commit={commit}
              history={history}
              restore={restore}
            />
          )}
        </Library>
        <Preview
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
          proof={() => {
            clock.pause()
            pause()
            show('proof')
          }}
          compared={candidate?.name}
          project={displayed}
          timeline={t}
          clock={clock}
          original={original}
          toggle={toggle}
          setRatio={(ratio) => commit({ ratio }, '更改画面比例')}
          pick={() => importMedia('pick')}
          demo={() => importMedia('demo')}
          error={report}
        />
        {layer && (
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
            error={report}
          />
        )}
        <Assistant
          key={draftKey}
          turns={turns}
          anchor={anchor}
          pin={(id) => {
            revokePendingRequest()
            pin(id)
            shareHistory(false)
          }}
          includeHistory={includeHistory}
          shareHistory={(value) => {
            revokePendingRequest()
            shareHistory(value)
          }}
          clearTurns={() => {
            revokePendingRequest()
            setTurns([])
            pin(undefined)
            shareHistory(false)
          }}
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
          prompt={prompt}
          type={type}
          submit={() => submit()}
          start={start}
          finish={finish}
          listening={listening}
          speech={speech}
          caps={caps}
          model={model}
          setModel={(value) => {
            revokePendingRequest()
            share(false)
            shareHistory(false)
            setModel(value)
          }}
          share={(value) => {
            revokePendingRequest()
            share(value)
          }}
          includeText={includeText}
          hasTranscript={!!p.transcript?.length}
          submitQuick={(text) => submit(text, true)}
          help={help}
        />
      </div>
      <Tracks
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
        detach={separate}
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
      {dialog === 'recent' && (
        <Recent
          items={recents}
          close={close}
          active={draftKey}
          open={(item) => {
            close()
            void importMedia('open', item)
          }}
          forget={async (item) => {
            if (item.draft && !window.confirm('确认删除此自动保存副本？原片与手动保存的工程不受影响。'))
              return
            try {
              await api.forget(item.key)
              setRecents(await api.recent())
            } catch (e) {
              report(e)
            }
          }}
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
        <Speakers project={p} selection={speakerSelection} close={close} commit={commit} />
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
      {dialog === 'proof' && (
        <Proof
          project={displayed}
          timeline={t}
          close={close}
          busy={setExporting}
          time={clock.time}
          selection={original ? undefined : range}
        />
      )}
      {dialog === 'export' && (
        <Delivery
          project={p}
          timeline={edited}
          close={close}
          busy={setExporting}
          queued={() => {
            close()
            notify('已加入后台导出队列，可继续剪辑')
          }}
          done={(path) => {
            close()
            notify('已导出至 ' + path)
          }}
        />
      )}
      {typeof dialog === 'object' && dialog.kind === 'effect' && (
        <EffectPanel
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
