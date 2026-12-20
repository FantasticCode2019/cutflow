import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { Operation } from '../core/types'

export function stamp(t: number, decimal = true) {
  const ticks = Math.round(Math.max(0, t) * 100),
    secs = Math.floor(ticks / 100)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    (secs >= 3600 ? pad(Math.floor(secs / 3600)) + ':' : '') +
    pad(Math.floor(secs / 60) % 60) +
    ':' +
    pad(secs % 60) +
    (decimal ? '.' + pad(ticks % 100) : '')
  )
}
import { effectLabel } from '../core/effects'
export const labels = {
  effect: '效果',
  cut: '删除片段',
  split: '分割',
  speed: '变速',
  volume: '原声音量',
  music: '背景音乐',
  zoom: '画面缩放',
  reframe: '竖版构图',
  caption: '字幕',
  motion: '渐进推镜',
  fade: '过黑转场',
  overlay: '补充画面',
}
export function describe(o: Operation) {
  if (o.layer)
    return (o.layer.sticker ? '贴纸 · 叠加 ' : '叠加 ') + o.layer.track + ' · 缩放 ' + o.layer.scale + '%'
  switch (o.kind) {
    case 'effect':
      return effectLabel(o)
    case 'caption':
      return (o.emphasis ? '重点字幕 · ' : '字幕 · ') + o.text
    case 'reframe':
      return o.reframe?.keys ? '竖版构图 · ' + o.reframe.keys.length + ' 个关键帧' : '竖版构图 · 固定位置'
    case 'speed':
    case 'motion':
    case 'zoom':
      return labels[o.kind] + ' · ' + o.value + '×'
    case 'music':
    case 'volume':
      return (o.detached ? '分离音频' : labels[o.kind]) + ' · ' + Math.round((o.value ?? 0.25) * 100) + '%'
    default:
      return labels[o.kind]
  }
}

export function Icon({
  title,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button type="button" className={'icon ' + className} title={title} aria-label={title} {...rest}>
      {children}
    </button>
  )
}
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = dialog.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <h2>{title}</h2>
        <Icon title="关闭" onClick={close}>
          <X />
        </Icon>
      </header>
      {children}
    </dialog>
  )
}

export class Transport {
  time = 0
  private listeners = new Set<(t: number) => void>()
  tick = (time: number) => {
    this.time = time
    for (const listener of this.listeners) listener(time)
  }
  subscribe = (cb: (t: number) => void) => {
    this.listeners.add(cb)
    cb(this.time)
    return () => {
      this.listeners.delete(cb)
    }
  }
  play = () => {}
  pause = () => {}
  seek = (t: number) => this.tick(t)
}
