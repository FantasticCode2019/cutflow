import { useEffect, useMemo, useRef, useState } from 'react'
import { buildMediaIndex, type SearchIndex } from '../core/mediaSearch'
import { mediaRoles } from '../core/mediaRoles'
import type { Project } from '../core/types'
import { buildSceneIndex } from './buildSceneIndex'

export function useMediaIndex(p: Project) {
  const videos = useMemo(() => {
    const roles = mediaRoles(p)
    return p.assets.filter((a) => a.kind === 'video' && !a.still && roles.get(a.id) !== 'sticker')
  }, [p])
  const [cache, setCache] = useState<SearchIndex[]>([])
  const [busy, status] = useState('')
  const [error, warn] = useState('')
  const [note, tell] = useState('')
  const active = useRef<AbortController | null>(null)
  const index = useMemo(() => {
    const ids = new Set(videos.map((v) => v.id))
    return buildMediaIndex(p, cache).filter((row) => ids.has(row.assetId))
  }, [p, cache, videos])
  function stop() {
    if (!active.current) return
    active.current.abort()
    active.current = null
    window.cutflow.cancel('media-index')
    window.cutflow.cancel('scenes')
    window.cutflow.cancel('intelligence')
    status('')
  }
  function run(label: string, work: (report: (message?: string) => void) => Promise<void>) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    status(label)
    warn('')
    tell('')
    const progress = (message?: string) => {
      controller.signal.throwIfAborted()
      if (message) status(message)
    }
    void work(progress)
      .catch((e: Error) => {
        if (!controller.signal.aborted)
          warn(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      })
      .finally(() => {
        if (active.current === controller) {
          active.current = null
          status('')
        }
      })
  }
  // Bounded IPC payloads. A large library stays searchable while the next
  // files are checked. Read-only lookup never starts a model request.
  function refresh() {
    run('正在读取本地索引…', async (progress) => {
      const online = videos.filter((a) => !a.offline)
      const next: SearchIndex[] = []
      let published = performance.now()
      for (let i = 0; i < online.length; i += 8) {
        progress('读取本地索引 · ' + Math.min(i + 8, online.length) + ' / ' + online.length)
        next.push(...(await window.cutflow.mediaIndex(online.slice(i, i + 8).map((a) => a.id))))
        progress()
        if (performance.now() - published > 300) {
          setCache([...next])
          published = performance.now()
        }
      }
      setCache(next)
    })
  }
  useEffect(() => {
    refresh()
    const unsubscribe = window.cutflow.onIndexProgress((message) => {
      if (active.current) status(message)
    })
    return () => {
      unsubscribe()
      stop()
    }
  }, [videos])
  function generate(id: string, part: number, kind: 'shot' | 'speech') {
    run(kind === 'shot' ? '正在本机选取关键画面…' : '正在准备原片音频…', async (progress) => {
      if (kind === 'shot') await buildSceneIndex(id, part, progress)
      progress()
      const result =
        kind === 'shot'
          ? (await window.cutflow.mediaIndex([id]))[0]
          : await window.cutflow.indexSpeech(id, part)
      progress()
      setCache((old) => [...old.filter((r) => r.assetId !== id), result])
      if (result.error) throw Error(result.error)
      tell(kind === 'shot' ? '已更新镜头索引' : '已更新台词索引')
    })
  }
  return { videos, index, busy, error, warn, note, refresh, generate, run, stop }
}
