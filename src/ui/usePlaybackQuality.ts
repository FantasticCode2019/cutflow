import { useEffect, useMemo, useState, type RefObject } from 'react'
import { dropWindow, previewSources, type PlaybackMode, type VideoSample } from '../core/playbackQuality'
import type { Asset, Timeline } from '../core/types'
import type { Transport } from './common'

function sample(screen: HTMLDivElement) {
  const result = new Map<object, VideoSample>()
  for (const video of screen.querySelectorAll('video')) {
    if (video.paused || video.seeking || !video.currentSrc || video.readyState < 2) continue
    const { totalVideoFrames, droppedVideoFrames } = video.getVideoPlaybackQuality()
    result.set(video, { source: video.currentSrc, frames: totalVideoFrames, dropped: droppedVideoFrames })
  }
  return result
}

export function usePlaybackQuality(
  screen: RefObject<HTMLDivElement | null>,
  t: Timeline,
  assets: Asset[],
  clock: Transport,
  playing: boolean,
) {
  const [mode, setMode] = useState<PlaybackMode>('auto')
  const [adaptive, adapt] = useState(false)
  const [drop, showDrop] = useState('')
  const [proxies, update] = useState(new Map<string, string>())
  const [progress, status] = useState('')
  const low = mode === 'smooth' || (mode === 'auto' && adaptive)
  useEffect(() => adapt(false), [t])
  useEffect(() => {
    if (!playing) return
    let previous = sample(screen.current!)
    let streak = 0
    const timer = setInterval(() => {
      const next = sample(screen.current!)
      const current = dropWindow(previous, next, streak)
      previous = next
      streak = current.streak
      if (current.frames) showDrop('丢帧 ' + (current.rate * 100).toFixed(1) + '%')
      if (mode === 'auto' && current.streak >= 2) adapt(true)
    }, 1000)
    return () => clearInterval(timer)
  }, [screen, playing, t, mode])

  // Proxy records are never added to a project or sent to the export API.
  // Retire references when the media library changes.
  useEffect(() => {
    const ids = new Set(assets.filter((a) => !a.offline).map((a) => a.id))
    update((current) =>
      [...current.keys()].every((id) => ids.has(id))
        ? current
        : new Map([...current].filter(([id]) => ids.has(id))),
    )
  }, [assets])

  useEffect(() => {
    status('')
    showDrop('')
    if (!low || !t.duration) return
    const requested = new Set<string>()
    const pending = new Set<string>()
    const candidates = new Set(
      assets
        .filter(
          (a) =>
            a.kind === 'video' &&
            !a.offline &&
            !a.still &&
            !a.gif &&
            (Math.max(a.width, a.height) > 640 || Math.min(a.width, a.height) > 360),
        )
        .map((a) => a.id),
    )
    let closed = false
    let failed = false
    const report = () =>
      status(
        pending.size
          ? '准备流畅代理 · ' + pending.size
          : failed
            ? '部分代理不可用'
            : requested.size
              ? '流畅代理已就绪'
              : '当前素材无需代理',
      )
    function request() {
      for (const id of previewSources(t, clock.time)) {
        if (!candidates.has(id) || requested.has(id)) continue
        requested.add(id)
        pending.add(id)
        void window.cutflow
          .smoothPreview(id)
          .then((url) => {
            if (!closed && url) update((old) => (old.get(id) === url ? old : new Map(old).set(id, url)))
          })
          .catch(() => {
            failed = true
          })
          .finally(() => {
            pending.delete(id)
            if (!closed) report()
          })
      }
      report()
    }
    // Sample transport changes at most once a second. Do no work while
    // resting on a paused shot, and debounce drag/seek bursts.
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = -1
    const unsubscribe = clock.subscribe((time) => {
      if (last < 0) {
        last = time
        request()
      } else if (last !== time && !timer) {
        timer = setTimeout(() => {
          timer = undefined
          last = clock.time
          request()
        }, 1000)
      }
    })
    return () => {
      closed = true
      unsubscribe()
      clearTimeout(timer)
      for (const id of pending) void window.cutflow.smoothPreview(id, true).catch(() => {})
    }
  }, [t, assets, clock, low])

  const media = useMemo(
    () =>
      low && playing && proxies.size
        ? assets.map((a) => (!a.offline && proxies.has(a.id) ? { ...a, url: proxies.get(a.id)! } : a))
        : assets,
    [low, playing, assets, proxies],
  )
  return {
    media,
    mode,
    change: (next: PlaybackMode) => {
      adapt(false)
      setMode(next)
    },
    feedback: [progress, playing ? drop : ''].filter(Boolean).join(' · '),
  }
}
