import { useEffect, useRef, useState } from 'react'
import type { Bridge, ProjectOrigin, RecentFile } from '../core/bridge'
import type { BrandItem } from '../core/brandLibrary'
import { isStickerAsset } from '../core/stickers'
import { stickerFilename } from '../core/stickerCatalog'
import { blank, sample, checkAssetCount, checkProject } from '../core/document'
import { appendMedia } from '../core/sequence'
import { checkDetach, detachAudio } from '../core/detach'
import type { Entry } from '../core/history'
import type { Asset, Clip, Project } from '../core/types'
import type { useEditorProject } from './useEditorProject'

interface Options {
  api: Pick<
    Bridge,
    | 'onStrip'
    | 'onPeaks'
    | 'recent'
    | 'forget'
    | 'retain'
    | 'discardImports'
    | 'open'
    | 'cancel'
    | 'onStatus'
    | 'demo'
    | 'speechSample'
    | 'builtinSticker'
    | 'loadBrand'
    | 'pick'
    | 'drop'
    | 'extractAudio'
  >
  editor: ReturnType<typeof useEditorProject>
  pause: () => void
  report: (error: unknown) => void
  notify: (message: string) => void
  openRecent: () => void
  onReset: (page: 'assets' | 'script') => void
}

export function useProjectFiles({ api, editor, pause, report, notify, openRecent, onReset }: Options) {
  const { project: p, canReplace, commit, isCurrent, edited, playback } = editor
  const { clock, highlight } = playback
  const [loading, load] = useState('')
  const [strips, setStrips] = useState(new Map<string, string>())
  const [peaks, setPeaks] = useState(new Map<string, number[]>())
  const [recents, setRecents] = useState<RecentFile[]>([])
  const importId = useRef(0)
  const recentId = useRef(0)

  useEffect(() => {
    const stop = api.onPeaks((a) => setPeaks((prev) => new Map(prev).set(a.id, a.peaks)))
    const end = api.onStrip((a) => setStrips((prev) => new Map(prev).set(a.id, a.strip)))
    return () => {
      stop()
      end()
    }
  }, [])

  async function showRecents(startup = false) {
    const id = ++recentId.current
    try {
      const items = await api.recent()
      if (id !== recentId.current || !isCurrent()) return
      setRecents(items)
      if (!startup || (items.some((item) => item.draft) && !importId.current)) {
        clock.pause()
        pause()
        openRecent()
      }
    } catch (e) {
      if (id === recentId.current && isCurrent()) report(e)
    }
  }

  useEffect(() => {
    void showRecents(true)
  }, [])

  async function forgetRecent(item: RecentFile) {
    if (item.draft && !window.confirm('确认删除此自动保存副本？原片与手动保存的工程不受影响。')) return
    const id = ++recentId.current
    try {
      await api.forget(item.key)
      const items = await api.recent()
      if (id === recentId.current && isCurrent()) setRecents(items)
    } catch (e) {
      if (id === recentId.current && isCurrent()) report(e)
    }
  }

  function reset(
    next: Project,
    action: string,
    recovery?: string,
    previous: Entry[] = [],
    relinked = false,
    origin?: ProjectOrigin,
  ) {
    editor.replace(next, action, recovery, previous, relinked, origin)
    // Invalidate every outstanding import, even when a new blank file
    // and the previous project happen to have identical revision numbers.
    importId.current++
    recentId.current++
    load('')
    onReset('assets')
    notify(relinked ? '已更新素材关联，请保存工程' : '')
    const active = new Set(next.assets.map((a) => a.id))
    api.retain([...active])
    setStrips((current) => new Map([...current].filter(([id]) => active.has(id))))
    setPeaks((current) => new Map([...current].filter(([id]) => active.has(id))))
  }

  function newProject() {
    if (!canReplace()) return
    if (loading) cancelImport()
    reset(blank(), '新建工程')
  }

  async function save() {
    if (loading) return
    await editor.save((doc) => {
      reset(doc.project, '重新加载磁盘工程', undefined, doc.history, doc.relinked, doc.origin)
      notify('已重新加载，本地修改已保留在自动保存中' + (doc.relinked ? ' · 请保存新的素材关联' : ''))
    })
  }

  function cancelImport() {
    importId.current++
    api.cancel('import')
    load('')
  }
  async function importMedia(
    kind:
      | 'open'
      | 'demo'
      | 'pick'
      | 'speech'
      | 'extra'
      | File[]
      | { stickers: true | File[] }
      | { builtin: string; place: (a: Asset) => boolean }
      | { brand: BrandItem; place?: (a: Asset) => boolean },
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
    // Keep undoable assets alive. Only retire new registrations that this
    // particular import failed to add, even if the project has since changed.
    let unused: Asset[] = []
    try {
      if (kind === 'open') {
        const doc = await api.open(recent?.key)
        if (doc && id === importId.current && isCurrent())
          reset(
            doc.project,
            recent?.draft ? '恢复自动保存' : '打开工程',
            recent?.draft ? recent.key : undefined,
            doc.history,
            doc.relinked,
            doc.origin,
          )
        return
      }
      if (typeof kind === 'object' && !Array.isArray(kind)) {
        if ('brand' in kind) {
          const { brand: item, place } = kind
          if (item.offline) throw Error('素材已离线，请先到品牌库重新连接')
          const candidates = p.assets.filter((a) => a.fingerprint === item.fingerprint).map((a) => a.id)
          const asset = await api.loadBrand(item.id, p.assets.length, candidates)
          const existing = p.assets.find((a) => a.id === asset.id)
          if (!existing) unused = [asset]
          if (id !== importId.current || !isCurrent()) return
          if (existing) {
            if (place) place(existing)
            else notify('该素材已在当前工程中')
            return
          }
          if (place) {
            if (place(asset)) unused = []
            return
          }
          const mediaRoles = item.role ? { ...p.mediaRoles, [asset.id]: item.role } : p.mediaRoles
          if (commit({ assets: [...p.assets, asset], mediaRoles }, '使用品牌素材 · ' + asset.name)) {
            unused = []
            notify('已加入当前工程的素材库 · ' + asset.name)
          }
          return
        }
        if ('builtin' in kind) {
          const asset = await api.builtinSticker(kind.builtin, p.assets.length)
          unused = [asset]
          if (id === importId.current && isCurrent() && kind.place(asset)) unused = []
          return
        }
        if (kind.stickers !== true && !kind.stickers.every((f) => stickerFilename(f.name)))
          throw Error('贴纸支持 GIF、PNG、JPEG 和静态 WebP')
        const files = await (kind.stickers === true
          ? api.pick(p.assets.length, true)
          : api.drop(kind.stickers, p.assets.length))
        unused = files
        if (id !== importId.current || !isCurrent() || !files.length) return
        if (!files.every(isStickerAsset)) throw Error('请选择静态图片或 GIF 贴纸')
        const seen = new Set(
          p.assets.filter((a) => !a.offline && isStickerAsset(a)).map((a) => a.fingerprint ?? a.path),
        )
        const added = files.filter((a) => {
          const key = a.fingerprint ?? a.path
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
        if (!added.length) return notify('贴纸已在当前工程中')
        checkAssetCount(p.assets.length + added.length)
        const mediaRoles = { ...p.mediaRoles }
        for (const asset of added) mediaRoles[asset.id] = 'sticker'
        if (commit({ assets: [...p.assets, ...added], mediaRoles }, '导入贴纸')) {
          unused = files.filter((a) => !added.includes(a))
          notify('已导入 ' + added.length + ' 张贴纸，点击或拖动添加到画面')
        }
        return
      }
      const files = await (kind === 'demo'
        ? api.demo()
        : kind === 'speech'
          ? api.speechSample()
          : kind === 'pick' || kind === 'extra'
            ? api.pick(p.assets.length)
            : api.drop(kind, p.assets.length))
      if (id !== importId.current || !isCurrent() || !files.length) return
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
        onReset('script')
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
      if (unused.length) {
        const ids = new Set(unused.map((a) => a.id))
        api.discardImports([...ids])
        setStrips((prev) => new Map([...prev].filter(([key]) => !ids.has(key))))
      }
      if (id === importId.current) load('')
    }
  }
  async function separate(clip: Clip) {
    if (playback.original || playback.candidate || loading) return
    const id = ++importId.current
    pause()
    clock.pause()
    try {
      const source = checkDetach(p, edited, clip)
      load('正在分离整条原始音频 · 包含已剪掉的部分')
      const audio = await api.extractAudio(source.id, p.assets.length)
      if (id !== importId.current || !isCurrent() || !audio) return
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

  return {
    loading,
    strips,
    peaks,
    recents,
    showRecents,
    forgetRecent,
    newProject,
    save,
    cancelImport,
    importMedia,
    separate,
  }
}
