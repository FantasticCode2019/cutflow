import { useState } from 'react'
import type { reviewSelection } from '../core/transcriptionScope'
import { Modal, stamp } from './common'
import './transcriptionReview.css'

type Review = ReturnType<typeof reviewSelection>

function Lines({ title, rows }: { title: string; rows: Review['before'] }) {
  const [limit, show] = useState(80)
  return (
    <section aria-label={title}>
      <h3>
        {title} · {rows.length} 句
      </h3>
      {!rows.length && <p>选区内没有旧语句</p>}
      {rows.slice(0, limit).map(({ cue, start, end, crossing }) => (
        <div key={cue.id}>
          <time>
            {stamp(start)} – {stamp(end)}
          </time>
          {crossing && <b>跨界</b>}
          {cue.speaker && <small>{cue.speaker}</small>}
          <span>{cue.text}</span>
          {Object.entries(cue.translations ?? {}).map(([language, text]) => (
            <small key={language}>
              {language} · {text}
            </small>
          ))}
        </div>
      ))}
      {rows.length > limit && <button onClick={() => show(limit + 80)}>显示更多</button>}
    </section>
  )
}

export function TranscriptionReview({
  value: { scope, before, after, crossing },
  close,
  accept,
}: {
  value: Review
  close: () => void
  accept: () => void
}) {
  return (
    <Modal title="核对选区识别结果" close={close}>
      <p>
        成片选区 {stamp(scope.start)} – {stamp(scope.end)} · 其他语句、手工字幕和剪辑保持不变。
      </p>
      {crossing > 0 && (
        <p role="alert" className="error">
          {crossing} 句跨出选区。整句替换会移除这些语句在选区外的文字和字幕。可取消后扩大选区再试。
        </p>
      )}
      <div className="transcription-review">
        <Lines title="原语句" rows={before} />
        <Lines title="新识别" rows={after} />
      </div>
      {!!before.length && <p>关联字幕将一并替换。未匹配的译文可在「双语字幕」中校对。</p>}
      <footer>
        <button className="secondary" onClick={close}>
          取消
        </button>
        <button className="primary" onClick={accept}>
          {crossing ? '确认整句替换' : before.length ? '确认替换' : '确认添加'}
        </button>
      </footer>
    </Modal>
  )
}
