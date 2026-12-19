import { useLayoutEffect, useMemo, useRef, type DragEvent, type PointerEvent, type RefObject } from 'react'
import { changesOrder, dropPoints, nearestDrop, scrollSpeed } from '../core/trackDrop'
import type { Asset, Timeline } from '../core/types'

const assetType = 'application/x-cutflow-asset'

type Options = {
  timeline: Timeline
  assets: Map<string, Asset>
  scroll: RefObject<HTMLDivElement | null>
  pps: number
  pause: () => void
  grab: (index: number) => void
  group?: readonly number[]
  moveClip?: (from: number, before: number) => void
  insertClip?: (assetId: string, before: number) => void
}

type Drop = {
  x: number
  y: number
  move?: { pointer: number; from: number; origin: number; clip: HTMLElement; moved?: boolean }
  frame?: number
  last?: number
}

export function useTrackDrop({
  timeline: t,
  assets,
  scroll,
  pps,
  pause,
  grab,
  group,
  moveClip,
  insertClip,
}: Options) {
  const points = useMemo(() => dropPoints(t), [t])
  const active = useRef<Drop | null>(null)
  const preview = useRef<HTMLDivElement>(null)
  function cancel() {
    const d = active.current
    if (d?.frame != null) cancelAnimationFrame(d.frame)
    if (d?.move) delete d.move.clip.dataset.moving
    if (preview.current) preview.current.hidden = true
    active.current = null
  }
  useLayoutEffect(() => {
    function interrupt(e: KeyboardEvent) {
      if (!active.current) return
      // The editor also binds shortcuts such as S, Space and Backspace.
      e.stopPropagation()
      if (e.key === 'Escape' || e.key === 'Delete' || e.key === 'Backspace') cancel()
    }
    window.addEventListener('keydown', interrupt, true)
    window.addEventListener('blur', cancel)
    window.addEventListener('dragend', cancel)
    return () => {
      window.removeEventListener('keydown', interrupt, true)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('dragend', cancel)
      cancel()
    }
  }, [t, pps, !!moveClip, !!insertClip])

  // Only the main video row accepts a drop. Test the actual pointer-up too,
  // since pointer capture continues over other tracks and outside the editor.
  function locate(x: number, y: number, tick?: { d: Drop; now: number }) {
    const lane = preview.current!.parentElement!.getBoundingClientRect()
    const viewport = scroll.current!
    const view = viewport.getBoundingClientRect()
    if (x < view.left || x >= view.right || y < lane.top || y >= lane.bottom) return
    let left = lane.left
    if (tick) {
      const { d, now } = tick
      const rate = scrollSpeed(x - view.left, view.width)
      const dt = Math.min(now - (d.last ?? now - 16), 32)
      d.last = now
      if (rate) {
        const previous = viewport.scrollLeft
        viewport.scrollLeft += (rate * dt) / 1000
        // Use the actual scroll delta so the preview and release agree.
        left += previous - viewport.scrollLeft
        if (previous !== viewport.scrollLeft) update(d)
      }
    }
    const point = nearestDrop(points, (x - left) / pps)
    return { ...point, view, left }
  }
  function update(d: Drop) {
    if (d.frame != null) return
    d.frame = requestAnimationFrame((now) => {
      d.frame = undefined
      if (active.current !== d) return
      const el = preview.current!
      const hit = locate(d.x, d.y, { d, now })
      if (!hit) {
        el.hidden = true
        return
      }
      const { time, before, view, left } = hit
      const stay = !!d.move && !changesOrder(group ?? d.move.from, before)
      const place =
        before === 0 ? '片头' : before === t.clips.length ? '片尾' : '第 ' + (before + 1) + ' 段前'
      const label = stay ? '位置不变' : (d.move ? '移至' : '插入到') + place
      if (el.dataset.label !== label) el.dataset.label = label
      el.classList.toggle('unchanged', stay)
      el.style.setProperty('--cut-x', time * pps + 'px')
      const cut = left + time * pps
      const placeLeft = cut > view.right - 160 || (cut >= d.x && cut > view.left + 160)
      const x = Math.max(view.left + 4, Math.min(d.x + (placeLeft ? -156 : 12), view.right - 156))
      el.style.setProperty('--card-x', x - left + 'px')
      el.hidden = false
    })
  }

  const handle = {
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      e.stopPropagation()
      if (!moveClip || active.current || e.button !== 0 || !e.isPrimary) return
      const clip = e.currentTarget.closest<HTMLElement>('[data-clip]')!
      const from = Number(clip.dataset.clip)
      pause()
      grab(from)
      e.currentTarget.setPointerCapture(e.pointerId)
      preview.current!.firstElementChild!.textContent = group?.length
        ? '已选 ' + group.length + ' 段'
        : assets.get(t.clips[from].assetId)!.name
      active.current = {
        x: e.clientX,
        y: e.clientY,
        move: { pointer: e.pointerId, from, origin: e.clientX, clip },
      }
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      const d = active.current
      if (!d?.move || d.move.pointer !== e.pointerId) return
      if (!d.move.moved) {
        if (Math.abs(e.clientX - d.move.origin) < 5) return
        d.move.moved = true
        d.move.clip.dataset.moving = ''
      }
      d.x = e.clientX
      d.y = e.clientY
      update(d)
    },
    onPointerUp(e: PointerEvent<HTMLDivElement>) {
      const m = active.current?.move
      if (!m || m.pointer !== e.pointerId) return
      const hit = m.moved && locate(e.clientX, e.clientY)
      cancel()
      if (hit && changesOrder(group ?? m.from, hit.before)) moveClip?.(m.from, hit.before)
    },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
  }

  const zone = {
    onDragOver(e: DragEvent<HTMLDivElement>) {
      if (!e.dataTransfer.types.includes(assetType)) return
      e.stopPropagation()
      if (active.current?.move) return
      if (!insertClip || !locate(e.clientX, e.clientY)) {
        e.dataTransfer.dropEffect = 'none'
        return cancel()
      }
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      // Chromium only exposes the payload at drop, never during dragover.
      if (!active.current) {
        pause()
        preview.current!.firstElementChild!.textContent = '素材库画面'
        active.current = { x: e.clientX, y: e.clientY }
      }
      active.current.x = e.clientX
      active.current.y = e.clientY
      update(active.current)
    },
    onDragLeave(e: DragEvent<HTMLDivElement>) {
      if (active.current?.move || e.currentTarget.contains(e.relatedTarget as Node | null)) return
      cancel()
    },
    onDrop(e: DragEvent<HTMLDivElement>) {
      if (!e.dataTransfer.types.includes(assetType)) return
      e.stopPropagation()
      e.preventDefault()
      if (!active.current || active.current.move) return
      const hit = locate(e.clientX, e.clientY)
      const id = e.dataTransfer.getData(assetType)
      cancel()
      if (hit && assets.get(id)?.kind === 'video') insertClip?.(id, hit.before)
    },
  }
  return { active, preview, handle, zone }
}
