import { useLayoutEffect, useRef } from 'react'
import { CornerDownLeft, MessagesSquare, Trash2 } from 'lucide-react'
import type { Turn } from '../core/assistantSession'
import type { Operation } from '../core/types'
import './conversation.css'

export function Conversation({
  turns,
  operations,
  choose,
  clear,
}: {
  turns: Turn[]
  operations: Operation[]
  choose: (turn: Turn, op: Operation) => void
  clear: () => void
}) {
  const log = useRef<HTMLOListElement>(null)
  useLayoutEffect(() => {
    const box = log.current
    if (!box) return
    let atEnd = true
    const trackScroll = () => {
      atEnd = box.scrollHeight - box.clientHeight - box.scrollTop < 2
    }
    const follow = () => {
      if (atEnd) box.scrollTop = box.scrollHeight
    }
    follow()
    const observer = new ResizeObserver(follow)
    observer.observe(box)
    box.addEventListener('scroll', trackScroll)
    return () => {
      observer.disconnect()
      box.removeEventListener('scroll', trackScroll)
    }
  }, [turns])
  const byId = new Map(operations.map((op) => [op.id, op]))
  return (
    <div className="conversation">
      {!turns.length ? (
        <div className="chat-empty">
          <MessagesSquare size={26} />
          <b>从一句剪辑指令开始</b>
          <p>试试「把原声音量调到 60%」，然后说「再小一点」。</p>
        </div>
      ) : (
        <ol ref={log} aria-label="本工程的剪辑对话">
          {turns.map((turn) => {
            const first = byId.get(turn.ids[0])
            const valid = first && turn.ids.every((id) => byId.has(id))
            return (
              <li key={turn.id}>
                <p>{turn.prompt}</p>
                <div>{turn.reply}</div>
                {valid ? (
                  <button onClick={() => choose(turn, first)} title="定位并接着修改这轮指令">
                    <CornerDownLeft />
                    继续修改
                  </button>
                ) : (
                  <small>{turn.ids.length ? '关联指令已变化' : '无可修改的单项'}</small>
                )}
              </li>
            )
          })}
        </ol>
      )}
      <div className="chat-info">
        <small>随工程保存最近 40 轮</small>
        {!!turns.length && (
          <button
            onClick={() => {
              if (window.confirm('清空当前工程的对话记录？已有剪辑指令和逐字稿会保留。')) clear()
            }}
          >
            <Trash2 />
            清空对话
          </button>
        )}
      </div>
    </div>
  )
}
