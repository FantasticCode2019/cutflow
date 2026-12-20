import { SilenceGroup } from './SilenceGroup'
import { useEffect, useRef, useMemo, useState } from 'react'
import { Conversation } from './Conversation'
import type { Turn } from '../core/assistantSession'
import {
  ArrowUp,
  AudioLines,
  Check,
  Circle,
  CircleHelp,
  Eye,
  EyeOff,
  FileCheck2,
  Loader,
  Mic,
  MessagesSquare,
  Pause,
  Pencil,
  Play,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import type { Capability } from '../core/bridge'
import type { Operation } from '../core/types'
import { describe, Icon, stamp } from './common'

type Props = {
  hands: { state: string; toggle: () => void; stop: () => void }
  turns: Turn[]
  anchor?: string
  pin: (id?: string) => void
  clearTurns: () => void
  includeHistory: boolean
  shareHistory: (value: boolean) => void
  readOnly?: boolean
  operations: Operation[]
  focused?: Operation
  focus: (o: Operation, edit?: boolean) => void
  remove: (o: Operation) => void
  toggle: (o: Operation) => void
  toggleGroup: (o: Operation) => void
  restoreGroup: (batchId: string) => void
  running: boolean
  busy: string
  resume: () => void
  pausedTask?: string
  discardTask: () => void
  pause: () => void
  prompt: string
  type: (s: string) => void
  submit: () => void
  start: (source: 'pointer' | 'key') => void
  finish: (source: 'pointer' | 'key') => void
  listening?: number
  speech?: string
  caps: Capability
  submitQuick: (s: string) => void
  includeText: boolean
  share: (v: boolean) => void
  hasTranscript: boolean
  model: boolean
  setModel: (v: boolean) => void
  reviewProposal?: () => void
  help: () => void
}
function Listening({ started }: { started: number }) {
  const [elapsed, tick] = useState(0)
  useEffect(() => {
    if (!started) return
    const timer = setInterval(() => tick(Math.floor((performance.now() - started) / 1000)), 500)
    return () => clearInterval(timer)
  }, [started])
  return (
    <span className="voice-status">
      {started ? stamp(elapsed, false) + ' · 松开执行' : '正在打开麦克风'} · Esc 取消
    </span>
  )
}
export function Assistant({
  turns,
  anchor,
  pin,
  clearTurns,
  includeHistory,
  shareHistory,
  operations,
  readOnly,
  focused,
  focus,
  remove,
  toggle,
  toggleGroup,
  restoreGroup,
  running,
  busy,
  resume,
  pausedTask,
  discardTask,
  pause,
  prompt,
  type,
  submit,
  start,
  finish,
  listening,
  speech,
  caps,
  model,
  includeText,
  share,
  hasTranscript,
  submitQuick,
  hands,
  setModel,
  reviewProposal,
  help,
}: Props) {
  const [chat, setChat] = useState(false)
  const reference = turns.find((t) => t.id === anchor)
  const batches = useMemo(() => {
    const groups = new Map<string, Operation[]>()
    for (const op of operations) {
      if (op.kind !== 'cut' || !op.batchId) continue
      const group = groups.get(op.batchId)
      if (group) group.push(op)
      else groups.set(op.batchId, [op])
    }
    return groups
  }, [operations])
  const pending = operations.filter((o) => o.status === 'pending'),
    active = running ? pending[0] : undefined
  const working = busy || active
  const input = useRef<HTMLTextAreaElement>(null)
  const recording = listening !== undefined
  useEffect(() => {
    if (speech && input.current) input.current.scrollTop = input.current.scrollHeight
  }, [speech])
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const target = active || focused
    if (target) list.current?.children.namedItem('task-' + target.id)?.scrollIntoView({ block: 'nearest' })
    else if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [active, focused, operations.length, chat])
  return (
    <section className="assistant pane">
      <header>
        <h2>
          <Sparkles />
          剪辑助手
        </h2>
        <div className="spacer" />
        {!readOnly && !working && !recording && reviewProposal && (
          <Icon title="审阅剪辑提案" onClick={reviewProposal}>
            <FileCheck2 />
          </Icon>
        )}
        {!readOnly && (
          <button
            className="chat-switch"
            aria-label="对话记录"
            aria-pressed={chat}
            title={chat ? '返回指令列表' : '查看对话并继续修改'}
            onClick={() => {
              hands.stop()
              setChat(!chat)
            }}
          >
            <MessagesSquare />
            {chat ? '指令' : '对话'}
          </button>
        )}
        {readOnly ? (
          <small>方案预览 · 只读</small>
        ) : working ? (
          <button className="secondary" onClick={pause}>
            <Pause />
            暂停
          </button>
        ) : pending.length || pausedTask ? (
          <>
            {pausedTask && (
              <Icon title="取消暂停的分析" onClick={discardTask}>
                <X />
              </Icon>
            )}
            <button className="secondary accent" onClick={resume} title="按当前剪辑检查后续任务并继续">
              <Play />
              继续
            </button>
          </>
        ) : (
          <Icon title="指令与语音帮助" onClick={help}>
            <CircleHelp />
          </Icon>
        )}
      </header>
      <div className="counter">
        {recording ? (
          <Listening started={listening} />
        ) : (
          <span>
            {busy ||
              (active
                ? '正在执行'
                : pausedTask
                  ? '已暂停 · ' + pausedTask
                  : pending.length
                    ? '已暂停'
                    : chat && !readOnly
                      ? '对话记录'
                      : '剪辑指令')}
          </span>
        )}
        {!recording && !!operations.length && (
          <small>
            {operations.filter((o) => o.status === 'applied').length} / {operations.length} 已应用
          </small>
        )}
      </div>
      {chat && !readOnly ? (
        <Conversation
          turns={turns}
          operations={operations}
          clear={clearTurns}
          choose={(turn, op) => {
            focus(op)
            pin(turn.id)
            setChat(false)
            input.current?.focus()
          }}
        />
      ) : !operations.length && readOnly ? (
        <div className="suggestions">
          <small>此方案未添加剪辑指令</small>
        </div>
      ) : !operations.length ? (
        <div className="suggestions">
          <p>用一句话调整视频</p>
          <small>选中片段或拖出范围，试试这些指令</small>
          {[
            '剪辑成 60 秒的精华，去掉停顿，加字幕',
            '剪掉开头 2 秒',
            '把这段放慢到 0.8 倍速',
            '删除静音',
            '第 2 到 5 秒右上角放一个跳动的爱心',
          ].map((text) => (
            <button
              key={text}
              disabled={speech !== undefined}
              onClick={() => {
                type(text)
                input.current?.focus()
              }}
            >
              {text}
            </button>
          ))}
        </div>
      ) : (
        <div className="tasks" ref={list}>
          {operations.map((o, i) => (
            <div
              key={o.id}
              id={'task-' + o.id}
              title={o.prompt || describe(o)}
              className={'task ' + o.status + (focused?.id === o.id ? ' selected' : '')}
            >
              {o.batchId && o.kind === 'cut'
                ? batches.get(o.batchId)?.[0] === o && (
                    <SilenceGroup
                      operations={batches.get(o.batchId)!}
                      active={focused?.batchId === o.batchId}
                      readOnly={readOnly}
                      select={() => toggleGroup(o)}
                      restore={() => restoreGroup(o.batchId!)}
                    />
                  )
                : o.prompt && operations[i - 1]?.prompt !== o.prompt && <p>{o.prompt}</p>}
              <div>
                <button onClick={() => focus(o)} className="task-main">
                  {o === active ? (
                    <Loader className="spin" />
                  ) : o.status === 'applied' ? (
                    <Check />
                  ) : o.status === 'disabled' ? (
                    <EyeOff />
                  ) : (
                    <Circle />
                  )}
                  <span>
                    {describe(o)}
                    <small>
                      {stamp(o.start)}
                      {o.kind !== 'split' ? ' – ' + stamp(o.end) : ''}
                    </small>
                  </span>
                </button>
                {!readOnly && (
                  <div className="actions">
                    <Icon title="修改指令" onClick={() => focus(o, true)}>
                      <Pencil />
                    </Icon>
                    <Icon title={o.status === 'applied' ? '停用指令' : '应用指令'} onClick={() => toggle(o)}>
                      {o.status === 'applied' ? <Eye /> : <EyeOff />}
                    </Icon>
                    <Icon title="删除指令" onClick={() => remove(o)}>
                      <Trash2 />
                    </Icon>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {!readOnly && (
        <>
          <div className="shortcuts">
            {['智能转场', '渐进推镜', '匹配画面', '自动配乐'].map((k) => (
              <button key={k} disabled={!!working || recording} onClick={() => submitQuick(k)}>
                {k}
              </button>
            ))}
          </div>
          <div className="composer">
            {reference && (
              <div className="reply-to">
                <span title={reference.prompt}>接着修改 · {reference.prompt}</span>
                <Icon title="取消指定对话" onClick={() => pin(undefined)}>
                  <X />
                </Icon>
              </div>
            )}
            <textarea
              ref={input}
              aria-label={speech !== undefined ? '语音识别预览' : '剪辑指令'}
              readOnly={speech !== undefined}
              maxLength={2000}
              placeholder={
                speech !== undefined
                  ? !recording
                    ? '正在识别完整指令…'
                    : !listening
                      ? '正在准备录音…'
                      : caps.asr === 'local'
                        ? '正在听，识别文字会显示在这里…'
                        : '正在听，松开后发送录音…'
                  : reference
                    ? '输入新的参数，例如「改成 50%」'
                    : caps.asr
                      ? '输入剪辑指令，或按住麦克风说话'
                      : '输入剪辑指令，Enter 执行'
              }
              value={speech ?? prompt}
              onChange={(e) => type(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  if (speech === undefined) submit()
                }
              }}
            />
            <div>
              {caps.llm ? (
                <select
                  aria-label="指令模式"
                  value={model ? 'llm' : 'local'}
                  onChange={(e) => setModel(e.target.value === 'llm')}
                >
                  <option value="local">本地指令</option>
                  <option value="llm">{caps.llm}</option>
                </select>
              ) : (
                <button className="local" onClick={help}>
                  <span />
                  本地指令
                </button>
              )}
              <div className="spacer" />
              {caps.asr && (
                <Icon
                  title={hands.state ? '关闭连续语音' : '连续语音'}
                  aria-pressed={!!hands.state}
                  className={hands.state ? 'recording' : ''}
                  disabled={recording}
                  onClick={hands.toggle}
                >
                  <AudioLines />
                </Icon>
              )}
              <Icon
                className={recording ? 'recording' : ''}
                title={
                  !caps.asr
                    ? '配置语音识别'
                    : caps.asr === 'remote'
                      ? '按住说话 · 发送录音到配置的服务'
                      : '按住说话 · 本地识别'
                }
                onPointerDown={(e) => {
                  if (e.button !== 0) return
                  e.currentTarget.setPointerCapture(e.pointerId)
                  start('pointer')
                }}
                onPointerUp={() => finish('pointer')}
                onPointerCancel={pause}
                onKeyDown={(e) => {
                  if (e.key === ' ') {
                    e.preventDefault()
                    if (!e.repeat) start('key')
                  }
                }}
              >
                {recording ? <AudioLines /> : <Mic />}
              </Icon>
              <Icon
                className="submit"
                title="发送指令 Enter"
                disabled={!prompt.trim() || !!busy || recording}
                onClick={submit}
              >
                <ArrowUp />
              </Icon>
            </div>
            {hands.state && (
              <small role="status">
                ● 连续语音 · {hands.state} · Esc 停止{caps.asr === 'remote' ? ' · 远程识别' : ''}
              </small>
            )}
            {!hands.state && caps.asr === 'remote' && <small>按住说话会将录音发送到配置的语音服务</small>}
            {model && hasTranscript && (
              <label className="model-lines">
                <input type="checkbox" checked={includeText} onChange={(e) => share(e.target.checked)} />
                附带成片逐字稿节选（最多 80 条）
              </label>
            )}
            {model && !!turns.length && (
              <label className="model-lines">
                <input
                  type="checkbox"
                  checked={includeHistory}
                  onChange={(e) => shareHistory(e.target.checked)}
                />
                本次附带最近指令（最多 3 条）
              </label>
            )}
            {model && <small>指令和时间信息将发送给所选模型</small>}
          </div>
        </>
      )}
    </section>
  )
}
