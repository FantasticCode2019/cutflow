import { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, FileText } from 'lucide-react'
import {
  alignTranslations,
  bilingualCaptions,
  captionText,
  readTranslations,
  type CaptionLayout,
} from '../core/bilingual'
import type { Cue, Project, Timeline } from '../core/types'
import { Icon, Modal, stamp } from './common'
import './bilingual.css'

const layouts: Record<CaptionLayout, string> = {
  'source-first': '原文在上',
  'translation-first': '译文在上',
  translation: '仅译文',
  source: '仅原文',
}
const pageSize = 20

type Props = {
  project: Project
  close: () => void
  commit: (change: Pick<Project, 'operations'>, action: string) => Timeline | undefined
}

export function Bilingual({ project, close, commit }: Props) {
  const cues = project.transcript ?? []
  const [{ translations, layout }, setDraft] = useState(() => readTranslations(project))
  const [unmatched, setUnmatched] = useState<Cue[]>([])
  const [index, focus] = useState(0)
  const [extra, browse] = useState(0)
  const [error, setError] = useState('')
  const [loading, load] = useState(false)
  const fields = useRef<(HTMLTextAreaElement | null)[]>([])
  const active = cues[index]
  const start = Math.floor(index / pageSize) * pageSize
  const unused = unmatched[extra]
  const missing = cues.length - translations.size
  function jump(next: number) {
    focus(next)
    requestAnimationFrame(() => fields.current[next % pageSize]?.focus())
  }
  function nextMissing() {
    for (let i = 1; i <= cues.length; i++) {
      const next = (index + i) % cues.length
      if (!translations.get(cues[next].id)?.trim()) return jump(next)
    }
  }
  function edit(id: string, value: string) {
    const updated = new Map(translations)
    if (value.trim()) updated.set(id, value)
    else updated.delete(id)
    setDraft({ translations: updated, layout })
  }
  function append() {
    edit(active.id, [translations.get(active.id)?.trim(), unused.text].filter(Boolean).join(' '))
    setUnmatched(unmatched.filter((c) => c !== unused))
    browse(Math.max(0, Math.min(extra, unmatched.length - 2)))
    jump(index)
  }
  async function importFile() {
    load(true)
    setError('')
    try {
      const cuesInFile = await window.cutflow.importSrt()
      if (!cuesInFile) return
      const result = alignTranslations(cues, cuesInFile)
      const merged = new Map(translations)
      for (const [id, text] of result.translations) merged.set(id, text)
      setDraft({ translations: merged, layout: layout === 'source' ? 'source-first' : layout })
      setUnmatched(result.unmatched)
      browse(0)
      jump(0)
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      load(false)
    }
  }
  function apply() {
    const operations = bilingualCaptions(project, translations, layout)
    if (operations.every((op, i) => op === project.operations[i])) return close()
    if (commit({ operations }, '字幕排版 · ' + layouts[layout])) close()
  }
  if (!active) return null
  return (
    <Modal title="双语字幕" close={close}>
      <div className="bilingual">
        <div className="translation-tools">
          <button className="secondary" disabled={loading} onClick={importFile}>
            <FileText />
            导入译文 SRT / VTT
          </button>
          <small>按原片时间匹配，替换对应译文</small>
          <div className="spacer" />
          <select
            aria-label="字幕排版"
            value={layout}
            onChange={(e) => setDraft({ translations, layout: e.target.value as CaptionLayout })}
          >
            {Object.entries(layouts).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </div>
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        <div className="translation-tools">
          <small aria-live="polite">
            原文 {cues.length} 句 · 已填 {translations.size} 句 · 缺译 {missing} 句
          </small>
          <button disabled={!missing} onClick={nextMissing}>
            下一处缺译
          </button>
          <div className="spacer" />
          {cues.length > pageSize && (
            <>
              <Icon title="上一页" disabled={!start} onClick={() => jump(start - pageSize)}>
                <ChevronLeft />
              </Icon>
              <small>
                {start + 1} – {Math.min(cues.length, start + pageSize)}
              </small>
              <Icon
                title="下一页"
                disabled={start + pageSize >= cues.length}
                onClick={() => jump(start + pageSize)}
              >
                <ChevronRight />
              </Icon>
            </>
          )}
        </div>
        {unused && (
          <div className="translation-tools unpaired">
            <small>
              未匹配译文 {extra + 1} / {unmatched.length}
            </small>
            <Icon title="上一条未匹配译文" disabled={!extra} onClick={() => browse(extra - 1)}>
              <ChevronLeft />
            </Icon>
            <span>
              <small>{stamp(unused.start)} </small>
              {unused.text}
            </span>
            <Icon
              title="下一条未匹配译文"
              disabled={extra + 1 >= unmatched.length}
              onClick={() => browse(extra + 1)}
            >
              <ChevronRight />
            </Icon>
            <button className="secondary" onClick={append}>
              追加到第 {index + 1} 句
            </button>
          </div>
        )}
        <div className="translation-rows" key={start}>
          {cues.slice(start, start + pageSize).map((cue, i) => (
            <label key={cue.id} className={cue === active ? 'current' : ''}>
              <span>
                <small>
                  {start + i + 1} · {stamp(cue.start)} – {stamp(cue.end)}
                </small>
                {cue.text}
              </span>
              <textarea
                ref={(field) => {
                  fields.current[i] = field
                }}
                aria-label={'第 ' + (start + i + 1) + ' 句译文'}
                placeholder="填写译文"
                value={translations.get(cue.id) ?? ''}
                onFocus={() => focus(start + i)}
                onChange={(e) => edit(cue.id, e.target.value)}
              />
            </label>
          ))}
        </div>
        <div className="translation-preview" aria-label="字幕排版预览">
          {captionText(active.text, translations.get(active.id) ?? '', layout)}
        </div>
        <footer>
          <small>
            {layout === 'source'
              ? '应用后清除字幕中的译文，可撤销。'
              : '缺译时保留原文。未匹配的译文不会写入字幕。'}
          </small>
          <div className="spacer" />
          <button onClick={close}>取消</button>
          <button className="primary" disabled={loading} onClick={apply}>
            应用字幕
          </button>
        </footer>
      </div>
    </Modal>
  )
}
