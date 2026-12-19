import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, FileText, Languages, Loader } from 'lucide-react'
import { alignTranslations, captionText, type CaptionLayout } from '../core/bilingual'
import { editions, saveEditions, translationExport } from '../core/subtitleLibrary'
import { translationCues, translationLanguages, type TranslationLanguage } from '../core/captionTranslation'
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
  timeline: Timeline
  model: string | null
  local: boolean
  close: () => void
  commit: (
    change: Pick<Project, 'operations' | 'transcript' | 'subtitleLibrary'>,
    action: string,
  ) => Timeline | undefined
}

export function Bilingual({ project, timeline, model, local, close, commit }: Props) {
  const cues = project.transcript ?? []
  const [library] = useState(() => editions(project))
  const initial = library.sets.get(library.target)!
  const [{ translations, layout }, setDraft] = useState({
    translations: initial.translations,
    layout: library.layout,
  })
  const [target, setTarget] = useState<TranslationLanguage>(library.target)
  const eligible = useMemo(
    () => (model ? translationCues(project, timeline) : []),
    [model, project, timeline],
  )
  const needed = useMemo(() => eligible.filter((cue) => !translations.has(cue.id)), [eligible, translations])
  const [unmatched, setUnmatched] = useState<Cue[]>(initial.unmatched)
  const [index, focus] = useState(0)
  const [extra, browse] = useState(0)
  const [error, setError] = useState('')
  const [loading, load] = useState<'speech' | 'file' | 'model'>()
  const [message, report] = useState('')
  const pending = useRef<(() => void) | undefined>(undefined)
  const touched = useRef(new Set<string>())
  useEffect(() => () => pending.current?.(), [])
  const fields = useRef<(HTMLTextAreaElement | null)[]>([])
  const active = cues[index]
  const start = Math.floor(index / pageSize) * pageSize
  const unused = unmatched[extra]
  const missing = cues.length - translations.size
  // Focus after the new page has mounted, before any subsequent keystroke.
  const nextField = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (nextField.current === undefined) return
    fields.current[nextField.current]?.focus()
    nextField.current = undefined
  }, [start])
  function jump(next: number) {
    focus(next)
    if (next >= start && next < start + pageSize) fields.current[next - start]?.focus()
    else nextField.current = next % pageSize
  }
  function nextMissing() {
    for (let i = 1; i <= cues.length; i++) {
      const next = (index + i) % cues.length
      if (!translations.get(cues[next].id)?.trim()) return jump(next)
    }
  }
  function edit(id: string, value: string) {
    markDirty(true)
    if (pending.current) touched.current.add(id)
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
  function stop() {
    pending.current?.()
    load(undefined)
    report(loading === 'model' ? '已取消翻译，保留现有译文。' : '已取消译英，保留现有译文。')
  }
  function dismiss() {
    if (dirty && !window.confirm('放弃尚未应用的各语言译文？')) return
    pending.current?.()
    close()
  }
  async function read(from: 'speech' | 'file' | 'model') {
    if (pending.current) return
    if (
      from === 'file' &&
      translations.size &&
      !window.confirm('导入将替换当前语言对应的译文，其他语言保留。继续吗？')
    )
      return
    const speech = from === 'speech'
    const remote = from === 'model'
    load(from)
    setError('')
    report(speech ? '正在准备原声译英…' : remote ? '请确认要发送的字幕。' : '')
    const off = from !== 'file' ? window.cutflow.onTranscript(report) : undefined
    const changed = new Set<string>()
    touched.current = changed
    const cancel = () => {
      pending.current = undefined
      off?.()
      if (from !== 'file') window.cutflow.cancel('assistant')
    }
    pending.current = cancel
    try {
      if (remote) {
        const input = await window.cutflow.translateCaptions(
          needed.map((cue) => cue.text),
          target,
        )
        if (pending.current !== cancel) return
        if (!input) return report('已取消翻译，未发送字幕。')
        markDirty(true)
        setDraft((current) => {
          const merged = new Map(current.translations)
          needed.forEach((cue, i) => {
            // An intentional deletion while the model runs also counts as an edit.
            if (!changed.has(cue.id) && !merged.has(cue.id)) merged.set(cue.id, input[i])
          })
          return {
            translations: merged,
            layout: current.layout === 'source' ? 'source-first' : current.layout,
          }
        })
        report(translationLanguages[target] + '草稿已生成，请校对后应用。')
        return
      }
      const input = await (speech ? window.cutflow.translateSpeech(project) : window.cutflow.importSrt())
      if (pending.current !== cancel || !input) return
      markDirty(true)
      const result = alignTranslations(cues, input)
      // Keep the editor usable while Whisper runs. Respect both previously
      // filled fields and corrections made during recognition.
      setDraft((current) => {
        const merged = new Map(current.translations)
        for (const [id, text] of result.translations) {
          if (!speech || (!merged.has(id) && !translations.has(id) && !changed.has(id))) merged.set(id, text)
        }
        return { translations: merged, layout: current.layout === 'source' ? 'source-first' : current.layout }
      })
      if (speech) {
        const key = (cue: Cue) => JSON.stringify([cue.start, cue.end, cue.text])
        setUnmatched((existing) => {
          const seen = new Set(existing.map(key))
          return existing.concat(result.unmatched.filter((cue) => !seen.has(key(cue))))
        })
        report(
          result.translations.size
            ? '译英完成，请核对英文草稿后应用。'
            : '未找到对齐的原文，请手动分配译文。',
        )
      } else {
        setUnmatched(result.unmatched)
        browse(0)
        jump(0)
      }
    } catch (e) {
      if (pending.current !== cancel) return
      report('')
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      if (pending.current === cancel) {
        pending.current = undefined
        off?.()
        load(undefined)
      }
    }
  }
  function remember() {
    library.sets.set(target, { translations, unmatched })
  }
  function switchLanguage(next: TranslationLanguage) {
    if (loading) return
    remember()
    setTarget(next)
    setError('')
    report('')
    const draft = library.sets.get(next)!
    setDraft({ translations: draft.translations, layout })
    setUnmatched(draft.unmatched)
    browse(0)
  }
  async function exportLanguage() {
    setError('')
    try {
      if (await window.cutflow.exportSrt(translationExport(project, translations, target)))
        report('已导出' + translationLanguages[target] + ' SRT，仅含已填且启用的译文。')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  function apply() {
    remember()
    const change = saveEditions(project, library.sets, target, layout)
    if (commit(change, '字幕排版 · ' + layouts[layout])) close()
  }
  const [dirty, markDirty] = useState(false)
  if (!active) return null
  return (
    <Modal title="双语字幕" close={dismiss}>
      <div className="bilingual">
        <div className="translation-tools">
          <button className="secondary" disabled={!!loading} onClick={() => read('file')}>
            <FileText />
            导入译文 SRT / VTT
          </button>
          {local &&
            (loading === 'speech' ? (
              <button className="secondary" onClick={stop}>
                <Loader className="spin" />
                取消译英
              </button>
            ) : (
              <button
                className="secondary"
                disabled={!!loading || !missing || target !== 'en'}
                onClick={() => read('speech')}
              >
                <Languages />
                原声译英
              </button>
            ))}
          <button
            className="secondary"
            disabled={!!loading || !translations.size}
            onClick={exportLanguage}
            title="按成片时间导出当前语言，跳过缺译及停用的字幕"
          >
            导出译文 SRT
          </button>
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
        <div className="translation-tools model-translation">
          <label>
            目标语言
            <select
              aria-label="目标语言"
              disabled={!!loading}
              value={target}
              onChange={(e) => switchLanguage(e.target.value as TranslationLanguage)}
            >
              {Object.entries(translationLanguages).map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                  {(
                    target === code
                      ? translations.size + unmatched.length
                      : library.sets.get(code as TranslationLanguage)!.translations.size +
                        library.sets.get(code as TranslationLanguage)!.unmatched.length
                  )
                    ? ' · 已填'
                    : ''}
                </option>
              ))}
            </select>
          </label>
          {model ? (
            <>
              {loading === 'model' ? (
                <button className="secondary" onClick={stop}>
                  <Loader className="spin" />
                  取消翻译
                </button>
              ) : (
                <button
                  className="secondary"
                  disabled={!!loading || !needed.length}
                  onClick={() => read('model')}
                >
                  <Languages />
                  翻译缺失字幕
                </button>
              )}
              <small>
                {needed.length
                  ? `确认后向模型发送 ${needed.length} 句原文。跳过已填、已停用和被剪切的句子。`
                  : '没有可自动补译的字幕。'}
              </small>
            </>
          ) : (
            <small>可手动填写、导入译文，或在设置中心配置翻译模型。</small>
          )}
        </div>
        {(local || message) && (
          <small role="status" className={message ? 'accent' : undefined}>
            {message || '本地 Whisper 自动识别原声音轨并译成英文，只补空白。手动修改的逐字稿不参与翻译。'}
          </small>
        )}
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
              ? '仅显示原文。所有语言及待匹配译文随工程保存。'
              : '应用后保存所有语言。缺译显示原文，未匹配保留待校对。'}
          </small>
          <div className="spacer" />
          <button onClick={dismiss}>取消</button>
          <button className="primary" disabled={!!loading} onClick={apply}>
            应用字幕
          </button>
        </footer>
      </div>
    </Modal>
  )
}
