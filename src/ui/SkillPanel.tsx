import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, Loader, Search, X } from 'lucide-react'
import { acceptsInput, skills } from '../core/skills/catalog'
import { previewTools } from '../core/skills/picture'
import { editorTools } from '../core/skills/editorTools'
import { canReplace, type Placement } from '../core/skills/placement'
import { validateSkill, type SkillParams, type SkillResult } from '../core/skills/schema'
import type { Asset, Clip, Project } from '../core/types'
import { Icon, Modal, stamp } from './common'
import './skillPanel.css'

const entries = Object.entries({ ...skills, ...editorTools })
const groups = [...new Set(entries.map(([, t]) => t.group))]
export type SkillLaunch = { tool: string; params?: SkillParams; source?: string }
type Props = {
  project: Project
  clip?: Clip
  time: number
  initial: SkillLaunch
  close: () => void
  busy: (on: boolean) => void
  edit: (tool: string) => void
  add: (a: Asset, placement: Placement, title: string) => string
}

function sourceTime(asset: Asset, clip: Clip | undefined, time: number) {
  if (clip?.assetId !== asset.id) return 0
  const position = clip.in + Math.max(0, Math.min(clip.end, time) - clip.start) * clip.speed
  return (
    Math.max(0, Math.min(Math.round(position * 1000), Math.floor((asset.duration - 0.001) * 1000))) / 1000
  )
}
function selectedParams(
  tool: string,
  asset: Asset | undefined,
  clip: Clip | undefined,
  time: number,
): SkillParams {
  if (asset && tool === 'crop')
    return { x: 0, y: 0, width: asset.width - (asset.width % 2), height: asset.height - (asset.height % 2) }
  if (asset && tool === 'freeze') return { at: sourceTime(asset, clip, time) }
  return {}
}

function ToolForm({
  project,
  clip,
  time,
  add,
  initial,
  close,
  busy,
  select,
  working,
  processing,
}: Props & {
  select: (s: SkillLaunch) => void
  working: boolean
  processing: (b: boolean) => void
}) {
  const { tool } = initial
  const def = skills[tool]
  const assets = useMemo(() => project.assets.filter((a) => acceptsInput(tool, a)), [project.assets, tool])
  const current = assets.find((a) => a.id === (initial.source ?? clip?.assetId)) ?? assets[0]
  const [ids, setIds] = useState(() =>
    tool === 'sequence' || !current
      ? []
      : [
          current.id,
          ...assets
            .filter((a) => a !== current)
            .slice(0, def.minInputs - 1)
            .map((a) => a.id),
        ],
  )
  const [params, setParams] = useState<SkillParams>(() => ({
    ...validateSkill(def, {}),
    ...selectedParams(tool, current, clip, time),
    ...initial.params,
  }))
  const [result, done] = useState<SkillResult>()
  const [error, fail] = useState('')
  const [placement, place] = useState<Placement>(() => (project.sequence.length ? 'library' : 'append'))
  const canSwap = canReplace(project, clip, ids, tool)
  const destination = placement === 'replace' && !canSwap ? 'library' : placement
  const media = def.output === 'video' || def.output === 'png'
  const first = assets.find((a) => a.id === ids[0])
  const mounted = useRef(true)
  const output = useRef<HTMLElement>(null)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (result || error) output.current?.scrollIntoView({ block: 'nearest' })
  }, [result, error])
  function reset() {
    done(undefined)
    fail('')
  }
  function inputs(next: string[]) {
    reset()
    setIds(next)
    if (next[0] !== ids[0])
      setParams({
        ...params,
        ...selectedParams(
          tool,
          assets.find((a) => a.id === next[0]),
          clip,
          time,
        ),
      })
    if (!canReplace(project, clip, next, tool) && placement === 'replace') place('library')
  }
  function move(i: number, j: number) {
    const next = [...ids]
    next.splice(j, 0, ...next.splice(i, 1))
    inputs(next)
  }
  async function submit(preview = false) {
    if (working) return
    reset()
    processing(true)
    busy(true)
    try {
      const data = await window.cutflow.runSkill(
        {
          tool,
          ids,
          params: validateSkill(def, params),
          ...(preview && first
            ? {
                previewAt: Math.min(
                  sourceTime(first, clip, time),
                  Math.max(0, first.duration - 1 / (first.fps || 30)),
                ),
              }
            : {}),
        },
        project.assets.length,
      )
      if (!data || !mounted.current) return
      if (data.asset) {
        const message = add(data.asset, destination, def.title)
        if (destination === 'replace') place('library')
        data.message += ' ' + message
      }
      done(data)
    } catch (e) {
      if (mounted.current)
        fail(
          (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 900),
        )
    } finally {
      if (mounted.current) {
        processing(false)
        busy(false)
      }
    }
  }
  return (
    <>
      <div className="skill-body">
        <div className="skill-heading">
          <h3>{def.title}</h3>
          <code>{tool}</code>
        </div>
        <p>{def.info}</p>
        <fieldset disabled={working}>
          {def.maxInputs === 1 && (
            <label>
              原始素材
              <select aria-label="原始素材" value={ids[0] ?? ''} onChange={(e) => inputs([e.target.value])}>
                {!assets.length && <option value="">请先导入适用的素材</option>}
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {stamp(a.duration)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {def.maxInputs > 1 && (
            <>
              <div className="skill-line">
                <span>
                  输入素材 · {ids.length} / {def.maxInputs}
                </span>
                {tool === 'sequence' && !!assets.length && (
                  <button type="button" onClick={() => inputs(ids.length ? [] : assets.map((a) => a.id))}>
                    {ids.length ? '清空列表' : '选中全部静图'}
                  </button>
                )}
              </div>
              {!!ids.length && (
                <ol className="skill-sources">
                  {ids.map((id, i) => (
                    <li key={id}>
                      <span>
                        {i + 1}　{assets.find((a) => a.id === id)?.name}
                      </span>
                      <Icon title="上移素材" disabled={!i} onClick={() => move(i, i - 1)}>
                        <ArrowUp />
                      </Icon>
                      <Icon title="下移素材" disabled={i === ids.length - 1} onClick={() => move(i, i + 1)}>
                        <ArrowDown />
                      </Icon>
                      <Icon title="移除此输入" onClick={() => inputs(ids.filter((x) => x !== id))}>
                        <X />
                      </Icon>
                    </li>
                  ))}
                </ol>
              )}
              {ids.length < def.maxInputs && assets.length > ids.length && (
                <select value="" aria-label="添加输入素材" onChange={(e) => inputs([...ids, e.target.value])}>
                  <option disabled value="">
                    ＋ 从素材库添加
                  </option>
                  {assets
                    .filter((a) => !ids.includes(a.id))
                    .map((a) => (
                      <option value={a.id} key={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              )}
            </>
          )}
          {def.minInputs > assets.length && (
            <p>可用素材不足，至少需要 {def.minInputs} 个。请关闭面板后从素材库导入。</p>
          )}
          {first && def.maxInputs === 1 && (
            <div className="skill-spec">
              {first.kind === 'video'
                ? first.width + ' × ' + first.height + '　' + Number(first.fps.toFixed(3)) + ' fps'
                : '音频'}
              　{first.hasAudio ? '含音轨' : '无音轨'}
            </div>
          )}
          {first && tool === 'crop' && (
            <div className="crop-source" style={{ aspectRatio: first.width + '/' + first.height }}>
              {first.poster && <img src={first.poster} alt="原片缩略图" />}
              <span
                aria-hidden="true"
                style={{
                  left: (Number(params.x) / first.width) * 100 + '%',
                  top: (Number(params.y) / first.height) * 100 + '%',
                  width: (Number(params.width) / first.width) * 100 + '%',
                  height: (Number(params.height) / first.height) * 100 + '%',
                }}
              />
            </div>
          )}
          <div className="skill-fields">
            {Object.entries(def.fields).map(([key, f]) => {
              const patch = (v: string | number) => {
                reset()
                setParams({ ...params, [key]: v })
              }
              return (
                <label key={key} className={f.type === 'text' && f.multiline ? 'wide' : ''}>
                  {f.label}
                  {f.type === 'choice' ? (
                    <select name={key} value={params[key]} onChange={(e) => patch(e.target.value)}>
                      {Object.entries(f.choices).map(([v, label]) => (
                        <option value={v} key={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                  ) : f.type === 'text' && f.multiline ? (
                    <textarea
                      name={key}
                      maxLength={f.max}
                      value={params[key]}
                      onChange={(e) => patch(e.target.value)}
                    />
                  ) : (
                    <input
                      type={f.type}
                      name={key}
                      value={params[key]}
                      {...(f.type === 'number'
                        ? { min: f.min, max: f.max, step: f.step }
                        : f.type === 'text'
                          ? { maxLength: f.max }
                          : {})}
                      onChange={(e) =>
                        patch(
                          f.type === 'number' && e.target.value !== ''
                            ? e.target.valueAsNumber
                            : e.target.value,
                        )
                      }
                    />
                  )}
                </label>
              )
            })}
          </div>
          {media && (
            <label>
              保存后
              <select
                aria-label="结果位置"
                value={destination}
                onChange={(e) => place(e.target.value as Placement)}
              >
                <option value="library">加入素材库</option>
                <option value="append">加入素材库并追加到主轨</option>
                {canSwap && <option value="replace">替换当前主轨素材实例，保留原片</option>}
              </select>
            </label>
          )}
        </fieldset>
        {media && <small>处理整份原始素材，包含时间线上已剪掉的部分。撤销工程修改会保留新文件。</small>}
        <section ref={output} aria-live="polite">
          {error && <p className="error">{error}</p>}
          {result && (
            <div className="skill-result">
              {result.frame && <img src={result.frame} alt="效果单帧预览" />}
              {result.asset &&
                (result.asset.imageUrl ? (
                  <img src={result.asset.imageUrl} alt="生成的联系表" />
                ) : (
                  <video
                    key={result.asset.id}
                    controls
                    playsInline
                    src={result.asset.url}
                    preload="metadata"
                  />
                ))}
              <div>{result.message}</div>
              {result.file && <small>{result.file}</small>}
              {result.rect && (
                <button
                  className="secondary"
                  onClick={() => select({ tool: 'crop', source: ids[0], params: result.rect })}
                >
                  使用建议矩形裁切 <ArrowRight />
                </button>
              )}
            </div>
          )}
        </section>
      </div>
      <footer>
        {working ? (
          <>
            <Loader className="spin" />
            正在处理…
            <button className="secondary" onClick={() => window.cutflow.cancel('skill')}>
              取消任务
            </button>
          </>
        ) : (
          <>
            <button className="secondary" onClick={close}>
              关闭面板
            </button>
            {previewTools.has(tool) && (
              <button className="secondary" disabled={!first} onClick={() => void submit(true)}>
                预览单帧
              </button>
            )}
            <button className="primary" disabled={ids.length < def.minInputs} onClick={() => void submit()}>
              {def.output === 'analysis'
                ? '开始分析'
                : tool === 'sequence' && !ids.length
                  ? '选择图片并生成…'
                  : def.output === 'html'
                    ? '保存报告…'
                    : def.output === 'png'
                      ? '生成图片…'
                      : '生成新视频…'}
            </button>
          </>
        )}
      </footer>
    </>
  )
}

export function SkillPanel(props: Props) {
  const [selected, select] = useState(props.initial)
  const [search, setSearch] = useState('')
  const [working, processing] = useState(false)
  const activeTool = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    activeTool.current?.scrollIntoView({ block: 'nearest' })
  }, [selected.tool, search])
  const existing = editorTools[selected.tool]
  const q = search.trim().toLowerCase()
  const matches = entries.filter(([id, t]) => (t.title + id + t.info).toLowerCase().includes(q))
  const canOpen = selected.tool === 'insert' || props.project.sequence.length > 0
  return (
    <Modal
      title="FFmpeg 工具"
      close={() => {
        if (!working) props.close()
      }}
    >
      <div className="skill-panel">
        <div className="skill-index">
          <label>
            <Search />
            <input
              type="search"
              placeholder="搜索工具或命令"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <nav>
            {!matches.length && <p>没有匹配的工具</p>}
            {groups.map((group) => {
              const items = matches.filter(([, d]) => d.group === group)
              return items.length ? (
                <section key={group}>
                  <h4>{group}</h4>
                  {items.map(([id, d]) => (
                    <button
                      type="button"
                      ref={selected.tool === id ? activeTool : undefined}
                      data-tool={id}
                      key={id}
                      aria-pressed={selected.tool === id}
                      disabled={working}
                      onClick={() => select({ tool: id })}
                    >
                      {d.title}
                    </button>
                  ))}
                </section>
              ) : null
            })}
          </nav>
        </div>
        <div className="skill-detail">
          {existing ? (
            <>
              <div className="skill-body">
                <div className="skill-heading">
                  <h3>{existing.title}</h3>
                  <code>{selected.tool}</code>
                </div>
                <p>{existing.info}</p>
                {!canOpen && <p>请先将视频加入主轨。</p>}
              </div>
              <footer>
                <button className="primary" disabled={!canOpen} onClick={() => props.edit(selected.tool)}>
                  {selected.tool === 'silence' ? '开始检测静音' : '打开编辑工具'} <ArrowRight />
                </button>
              </footer>
            </>
          ) : (
            <ToolForm
              key={selected.tool}
              {...props}
              initial={selected}
              select={(s) => {
                select(s)
                setSearch('')
              }}
              working={working}
              processing={processing}
            />
          )}
        </div>
      </div>
    </Modal>
  )
}
