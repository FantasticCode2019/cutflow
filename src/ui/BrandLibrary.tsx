import { useMemo, useState, type FormEvent } from 'react'
import {
  AudioLines,
  Copy,
  Film,
  Image as ImageIcon,
  LibraryBig,
  Link2,
  Link2Off,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import {
  brandTags,
  searchBrand,
  type BrandCommand,
  type BrandItem,
  type BrandMode,
} from '../core/brandLibrary'
import { roleNames, type MediaRole } from '../core/mediaRoles'
import type { Asset } from '../core/types'
import { Icon, stamp } from './common'
import './brandLibrary.css'

type Props = {
  assets: Asset[]
  items: BrandItem[]
  disabled: boolean
  update: (command: BrandCommand) => Promise<boolean>
  useItem: (item: BrandItem) => void
  roles: Map<string, MediaRole>
}

type Editor = { action: 'add' } | { action: 'edit' | 'remove'; item: BrandItem }

function BrandForm({
  editor,
  assets,
  roles,
  disabled,
  update,
  close,
}: Pick<Props, 'assets' | 'roles' | 'disabled' | 'update'> & {
  editor: Editor
  close: () => void
}) {
  const item = editor.action === 'add' ? undefined : editor.item
  const [assetId, select] = useState('')
  const [mode, setMode] = useState<BrandMode>('copy')
  const [role, setRole] = useState<MediaRole | ''>(item?.role ?? '')
  const [tags, setTags] = useState(item?.tags.join('，') ?? '')
  const [error, setError] = useState('')
  const source = item ?? assets.find((asset) => asset.id === assetId)
  const system = !item && !assetId
  const remove = editor.action === 'remove'

  async function save(e: FormEvent) {
    e.preventDefault()
    if (disabled) return
    if (editor.action === 'remove') {
      await update({ action: 'remove', id: editor.item.id })
      return
    }
    try {
      const fields = {
        tags: brandTags(
          tags
            .split(/[,，、]/)
            .map((s) => s.trim())
            .filter(Boolean),
        ),
        role: source?.kind === 'audio' ? undefined : role || undefined,
      }
      setError('')
      await update(
        item
          ? { action: 'edit', id: item.id, ...fields }
          : { action: 'add', assetId: assetId || undefined, mode, ...fields },
      )
    } catch (err) {
      setError((err as Error).message)
    }
  }
  return (
    <form
      className="brand-form"
      aria-label={remove ? '移出品牌素材' : item ? '编辑品牌素材' : '添加品牌素材'}
      onSubmit={save}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && !disabled) close()
      }}
    >
      <div className="brand-fields">
        <strong>{remove ? '从品牌库移出？' : item ? '编辑品牌素材' : '添加品牌素材'}</strong>
        {item ? (
          <span className="brand-name" title={item.name}>
            {item.name}
          </span>
        ) : (
          <>
            <label>
              素材来源
              <select
                aria-label="素材来源"
                autoFocus
                disabled={disabled}
                value={assetId}
                title={source?.name}
                onChange={(e) => {
                  select(e.target.value)
                  setRole(roles.get(e.target.value) ?? '')
                }}
              >
                <option value="">选择本机文件（可多选）</option>
                {!!assets.length && (
                  <optgroup label="当前工程">
                    {assets.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
            <label>
              保存方式
              <select
                aria-label="保存方式"
                value={mode}
                disabled={disabled}
                onChange={(e) => setMode(e.target.value as BrandMode)}
              >
                <option value="copy">复制到品牌库</option>
                <option value="reference">引用原文件</option>
              </select>
            </label>
            <small>
              {mode === 'copy'
                ? '在本机保存副本，移动原文件后仍可使用。'
                : '仅记录原文件位置。文件移动后需重新连接。'}
            </small>
          </>
        )}
        {remove ? (
          <p>原文件和库内副本都会保留，已使用此素材的工程不受影响。</p>
        ) : (
          <>
            {source?.kind !== 'audio' && (
              <label>
                素材用途
                <select
                  aria-label="品牌素材用途"
                  disabled={disabled}
                  value={role}
                  onChange={(e) => setRole(e.target.value as MediaRole | '')}
                >
                  <option value="">自动</option>
                  <option value="main">{roleNames.main}</option>
                  <option value="broll">{roleNames.broll}</option>
                  {(system || source?.gif || source?.still) && (
                    <option value="sticker">{roleNames.sticker}</option>
                  )}
                </select>
              </label>
            )}
            {system && role && (
              <small>
                {role === 'sticker'
                  ? '请选择静态图片或 GIF。'
                  : '请选择视频或图片。如需同时添加音频，请选自动。'}
              </small>
            )}
            <label>
              品牌标签
              <input
                aria-label="品牌标签"
                autoFocus={!!item}
                disabled={disabled}
                placeholder="多个标签用逗号分隔"
                value={tags}
                onChange={(e) => {
                  setTags(e.target.value)
                  setError('')
                }}
              />
            </label>
            {error && (
              <small role="alert" className="error">
                {error}
              </small>
            )}
          </>
        )}
      </div>
      <div className="brand-actions">
        <button className="secondary" type="button" autoFocus={remove} disabled={disabled} onClick={close}>
          取消
        </button>
        <button
          type="submit"
          className={remove ? 'brand-remove' : 'primary'}
          disabled={disabled || (!!assetId && !source)}
        >
          {remove ? '确认移出' : item ? '保存修改' : system ? '选择文件并添加' : '添加到品牌库'}
        </button>
      </div>
    </form>
  )
}

export default function BrandLibrary({ assets, items, disabled, update, useItem, roles }: Props) {
  const [editor, open] = useState<Editor>()
  const [query, search] = useState('')
  const [busy, setBusy] = useState(false)
  const visible = useMemo(() => searchBrand(items, query), [items, query])
  const blocked = disabled || busy
  async function change(command: BrandCommand) {
    if (blocked) return false
    setBusy(true)
    try {
      const done = await update(command)
      if (done) {
        if (command.action === 'add' || command.action === 'edit') search('')
        open(undefined)
      }
      return done
    } finally {
      setBusy(false)
    }
  }
  if (editor)
    return (
      <BrandForm
        editor={editor}
        assets={assets}
        roles={roles}
        disabled={blocked}
        update={change}
        close={() => open(undefined)}
      />
    )
  return (
    <section className="brand-library" aria-label="品牌素材库" aria-busy={busy}>
      <div className="brand-actions">
        <button className="import" disabled={blocked} onClick={() => open({ action: 'add' })}>
          <Plus />
          添加品牌素材
        </button>
        <Icon title="刷新品牌库" disabled={blocked} onClick={() => void change({ action: 'list' })}>
          <RefreshCw className={busy ? 'spin' : ''} />
        </Icon>
      </div>
      <div className="search">
        <Search />
        <input
          aria-label="搜索品牌素材"
          placeholder="搜索文件名、用途或标签"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {query && (
          <Icon title="清空搜索" onClick={() => search('')}>
            <X />
          </Icon>
        )}
      </div>
      <div className="brand-results" key={query}>
        {visible.map((item) => {
          const { name, offline } = item
          const Media = item.kind === 'audio' ? AudioLines : item.still || item.gif ? ImageIcon : Film
          const type = item.gif ? 'GIF' : item.still ? '图片' : item.kind === 'audio' ? '音频' : '视频'
          const Storage = offline ? Link2Off : item.mode === 'copy' ? Copy : Link2
          return (
            <article key={item.id} aria-label={name} className="brand-item">
              <div className="brand-entry">
                <div className="brand-preview">
                  {item.poster ? (
                    <img alt="" src={item.poster} loading="lazy" draggable={false} />
                  ) : (
                    <Media />
                  )}
                  {!item.still && <small>{stamp(item.duration, false)}</small>}
                </div>
                <div>
                  <strong className="brand-name" title={name}>
                    {name}
                  </strong>
                  <small className={offline ? 'brand-offline' : ''}>
                    <Storage />
                    {offline ? '离线' : item.mode === 'copy' ? '副本' : '引用'}
                    {' · '}
                    {item.role ? roleNames[item.role] : type}
                  </small>
                </div>
              </div>
              <div className="brand-actions">
                {offline ? (
                  <button
                    className="brand-relink"
                    aria-label={'重新连接 ' + name}
                    title="选择原始文件重新连接"
                    disabled={blocked}
                    onClick={() => void change({ action: 'relink', id: item.id })}
                  >
                    重新连接
                  </button>
                ) : (
                  <button
                    className="brand-use"
                    aria-label={'使用 ' + name}
                    title="加入当前工程素材区，时间线保持不变"
                    disabled={blocked}
                    onClick={() => useItem(item)}
                  >
                    使用
                  </button>
                )}
                <div className="brand-tags">
                  {item.tags.map((tag) => (
                    <button key={tag} title={tag} onClick={() => search(tag)}>
                      #{tag}
                    </button>
                  ))}
                </div>
                <Icon
                  title={'编辑 ' + name}
                  disabled={blocked}
                  onClick={() => open({ action: 'edit', item })}
                >
                  <Pencil />
                </Icon>
                <Icon
                  title={'移出 ' + name}
                  disabled={blocked}
                  onClick={() => open({ action: 'remove', item })}
                >
                  <X />
                </Icon>
              </div>
            </article>
          )
        })}
        {!visible.length && (
          <div className="brand-empty">
            <LibraryBig />
            {items.length ? (
              <>
                <p>没有匹配的品牌素材</p>
                <button onClick={() => search('')}>显示全部</button>
              </>
            ) : (
              <p>把常用片头、贴纸和配乐加入品牌库，在本机的不同工程中使用。</p>
            )}
          </div>
        )}
      </div>
      {!!items.length && (
        <small className="brand-count" role="status">
          {visible.length} 项 · 使用后加入当前工程素材区
        </small>
      )}
    </section>
  )
}
