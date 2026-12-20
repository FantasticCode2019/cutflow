import type { DragEvent } from 'react'
import type { BrandItem } from '../core/brandLibrary'
import type { Asset } from '../core/types'
import { isStickerAsset } from '../core/stickers'
import { stickerCatalog } from '../core/stickerCatalog'
import { newSticker } from '../core/layerEditing'
import { editFps } from '../core/editClock'
import type { useEditorProject } from './useEditorProject'
import type { useProjectFiles } from './useProjectFiles'

export const stickerMime = 'application/x-cutflow-sticker'
export type PlaceSticker = (key: string, target?: { x: number; y: number } | { time: number }) => void

// The drop payload identifies an existing asset or a bundled design, never a file path.
export function stickerZone(place?: PlaceSticker, pps?: number) {
  if (!place) return {}
  return {
    onDragOver(e: DragEvent<HTMLDivElement>) {
      if (!e.dataTransfer.types.includes(stickerMime)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'copy'
      e.currentTarget.dataset.stickerTarget = 'true'
    },
    onDragLeave(e: DragEvent<HTMLDivElement>) {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) delete e.currentTarget.dataset.stickerTarget
    },
    onDrop(e: DragEvent<HTMLDivElement>) {
      delete e.currentTarget.dataset.stickerTarget
      if (!e.dataTransfer.types.includes(stickerMime)) return
      e.preventDefault()
      e.stopPropagation()
      const key = e.dataTransfer.getData(stickerMime)
      const { left, top, width, height } = e.currentTarget.getBoundingClientRect()
      const x = e.clientX - left,
        y = e.clientY - top
      if (!key || x < 0 || y < 0 || x > width || y > height) return
      place(key, pps ? { time: x / pps } : { x: (100 * x) / width, y: (100 * y) / height })
    },
  }
}
// A file explicitly imported by the user remains a separate library item
// even if it has the exact same bytes as a stock design.
export function packagedSticker(a: Asset) {
  if (!isStickerAsset(a) || !/[\\/]cutflow-stickers[\\/][a-f0-9]{20}[\\/]/i.test(a.path)) return
  return stickerCatalog.find((s) => a.name === s.name + (s.gif ? '.gif' : '.png'))
}
export function stickerId(a: Asset) {
  return packagedSticker(a)?.key ?? 'asset:' + (a.fingerprint || a.id)
}

export function storedStickers(list: 'recent' | 'favorites'): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem('cutflow-stickers-' + list) || '[]')
    if (Array.isArray(data)) return data.filter((v) => typeof v === 'string').slice(0, 500)
  } catch {}
  return []
}
export function saveStickers(list: 'recent' | 'favorites', keys: string[]) {
  try {
    localStorage.setItem('cutflow-stickers-' + list, JSON.stringify(keys))
    window.dispatchEvent(new Event('cutflow-stickers'))
  } catch {}
}
export function stickerPlacement(
  editor: ReturnType<typeof useEditorProject>,
  files: ReturnType<typeof useProjectFiles>['importMedia'],
  report: (e: unknown) => void,
  brand: BrandItem[] = [],
): PlaceSticker {
  const { project, edited, playback, locks } = editor
  const { clock, range } = playback
  return (key, target) => {
    try {
      if (!edited.duration) throw Error('请先在主轨添加视频或图片，再放置贴纸')
      if (playback.original || playback.candidate) throw Error('请先切换到成片再放置贴纸')
      clock.pause()
      const at = target && 'time' in target ? target.time : undefined
      const last = Math.max(0, edited.duration - 1 / editFps(edited.fps))
      const start =
        at !== undefined
          ? Math.min(at, last)
          : (range?.[0] ?? (clock.time >= edited.duration - 1e-8 ? 0 : Math.min(clock.time, last)))
      const place = (asset: Asset) => {
        const op = newSticker(edited, asset, start, at === undefined ? range?.[1] : undefined, locks)
        if (target && 'x' in target) Object.assign(op.layer, target)
        const assets = project.assets.includes(asset) ? project.assets : [...project.assets, asset]
        const mediaRoles =
          assets === project.assets
            ? project.mediaRoles
            : { ...project.mediaRoles, [asset.id]: 'sticker' as const }
        if (
          !editor.commit(
            { assets, mediaRoles, operations: project.operations.concat(op) },
            '添加贴纸 · ' + asset.name,
          )
        )
          return false
        clock.tick(start)
        playback.highlight(op)
        saveStickers('recent', [key, ...storedStickers('recent').filter((k) => k !== key)].slice(0, 40))
        return true
      }
      const asset = project.assets.find((a) => !a.offline && isStickerAsset(a) && stickerId(a) === key)
      if (asset) place(asset)
      else if (stickerCatalog.some((s) => s.key === key)) void files({ builtin: key, place })
      else {
        const item = brand.find((b) => b.role === 'sticker' && 'brand:' + b.id === key)
        if (!item) throw Error('找不到此贴纸，请重新导入')
        void files({ brand: item, place })
      }
    } catch (e) {
      report(e)
    }
  }
}
