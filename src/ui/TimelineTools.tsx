import { useState } from 'react'
import { Lock, LockOpen, ListChecks, MoveHorizontal, BetweenVerticalStart } from 'lucide-react'
import { editFps } from '../core/editClock'
import type { TrimEdge } from '../core/edgeTrim'
import type { EdgeChange } from '../core/extendTrim'
import type { TrackSelection, GroupMove } from '../core/groupEditing'
import { trackLabel, type TrackId } from '../core/trackLocks'
import type { Timeline } from '../core/types'
import { Icon, Modal, stamp } from './common'

export type TrackControls = {
  locks: ReadonlySet<TrackId>
  toggleLock: (id?: TrackId) => void
  group?: TrackSelection
  chooseGroup: (next?: TrackSelection) => void
  moveGroup: (items: TrackSelection, move: GroupMove) => void
  editEdge: (change: EdgeChange) => void
  notify: (message: string) => void
}
export function TrackLock({
  id,
  locks,
  toggleLock,
}: { id: TrackId } & Pick<TrackControls, 'locks' | 'toggleLock'>) {
  const locked = locks.has(id)
  const label = (locked ? '解锁' : '锁定') + trackLabel(id) + '轨'
  return (
    <Icon className="track-lock" title={label} aria-pressed={locked} onClick={() => toggleLock(id)}>
      {locked ? <Lock /> : <LockOpen />}
    </Icon>
  )
}

function FineEdit({
  timeline: t,
  index,
  group,
  close,
  moveGroup,
  editEdge,
}: { timeline: Timeline; index: number; close: () => void } & Pick<
  TrackControls,
  'group' | 'moveGroup' | 'editEdge'
>) {
  const clips = !!group?.clips.length
  const [edge, setEdge] = useState<TrimEdge>('end')
  const [action, setAction] = useState('restore')
  const [frames, setFrames] = useState(1)
  const [before, setBefore] = useState(t.clips.length)
  const join = index + (edge === 'end' ? 1 : 0)
  const rolling = action !== 'restore'
  const missingNeighbour = !group && rolling && (!join || join === t.clips.length)
  const offset = frames / editFps(t.fps)
  return (
    <Modal title={group ? '移动所选' : '精调边缘'} close={close}>
      <form
        className="timeline-adjust"
        onKeyDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          if (missingNeighbour) return
          close()
          if (group) moveGroup(group, clips ? { before } : { seconds: offset })
          else
            editEdge({
              index,
              edge,
              roll: rolling,
              delta: offset * (rolling ? (action === 'earlier' ? -1 : 1) : edge === 'start' ? -1 : 1),
            })
        }}
      >
        {clips ? (
          <>
            <p>
              按主轨原顺序集中到切点。片段内的指令与分离音频随原片移动。额外选中的内容按首段的位移同步调整。
            </p>
            <label>
              插入位置
              <select value={before} onChange={(e) => setBefore(Number(e.target.value))}>
                {t.clips.map((c, i) => (
                  <option value={i} key={i}>
                    第 {i + 1} 段前 · {stamp(c.start)}
                  </option>
                ))}
                <option value={t.clips.length}>片尾</option>
              </select>
            </label>
          </>
        ) : (
          <>
            {group ? (
              <p>按成片时间平移所选内容，负数向前，正数向后。分离音频需同时选择对应的主轨片段。</p>
            ) : (
              <>
                <p>向外恢复可用原片，或改变相邻片段的切点并保持总时长。按住 Shift 拖动边缘也可联动。</p>
                <div className="pair">
                  <label>
                    调整边缘
                    <select value={edge} onChange={(e) => setEdge(e.target.value as TrimEdge)}>
                      <option value="start">片头</option>
                      <option value="end">片尾</option>
                    </select>
                  </label>
                  <label>
                    调整方式
                    <select value={action} onChange={(e) => setAction(e.target.value)}>
                      <option value="restore">向外恢复</option>
                      <option value="earlier">切点联动 · 提前</option>
                      <option value="later">切点联动 · 推迟</option>
                    </select>
                  </label>
                </div>
              </>
            )}
            <label>
              调整帧数
              <input
                type="number"
                min={group ? undefined : 1}
                step={1}
                required
                defaultValue={1}
                onChange={(e) => setFrames(e.target.valueAsNumber)}
              />
            </label>
            <small>
              {Number.isFinite(offset) ? offset.toFixed(3) : '—'} 秒 · 每秒 {t.fps ?? 30} 帧
            </small>
            {missingNeighbour && <p className="error">这一侧没有相邻片段</p>}
          </>
        )}
        <footer>
          <button type="button" className="secondary" onClick={close}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={missingNeighbour || (!clips && (!Number.isSafeInteger(frames) || !frames))}
          >
            {group ? '移动' : '应用'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}

export function TimelineTools({
  locks,
  toggleLock,
  group,
  moveGroup,
  editEdge,
  index,
  timeline,
  toggleGroup,
  canEdit,
  pause,
}: Pick<TrackControls, 'locks' | 'toggleLock' | 'group' | 'moveGroup' | 'editEdge'> & {
  index: number
  timeline: Timeline
  toggleGroup: () => void
  canEdit: boolean
  pause: () => void
}) {
  const [editing, open] = useState<Timeline>()
  const count = group ? group.clips.length + group.ids.length : 0
  return (
    <>
      <button
        type="button"
        className="select-many"
        title="多选 · 也可按住 ⌘ / Ctrl 或 Shift 点击"
        aria-pressed={!!group}
        disabled={!canEdit}
        onClick={toggleGroup}
      >
        <ListChecks />
        {group ? '已选 ' + count : '多选'}
      </button>
      <Icon
        title={group ? '移动所选' : '精调边缘'}
        disabled={!canEdit || (group ? !count : index < 0)}
        onClick={() => {
          pause()
          open(timeline)
        }}
      >
        {group ? <MoveHorizontal /> : <BetweenVerticalStart />}
      </Icon>
      {!!locks.size && (
        <Icon title="解锁全部轨道" className="unlock-tracks" onClick={() => toggleLock()}>
          <LockOpen />
        </Icon>
      )}
      {editing === timeline && canEdit && (group ? count > 0 : index >= 0) && (
        <FineEdit
          timeline={timeline}
          index={index}
          group={group}
          close={() => open(undefined)}
          moveGroup={moveGroup}
          editEdge={editEdge}
        />
      )}
    </>
  )
}
