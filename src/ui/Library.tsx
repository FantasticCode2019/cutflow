import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AudioLines,
  Captions,
  Film,
  FolderOpen,
  Clapperboard,
  Grid2X2,
  Image as ImageIcon,
  Layers,
  List,
  Plus,
  PanelLeftOpen,
  PictureInPicture2,
  ScanSearch,
  Search,
  Sticker,
  Upload,
  X,
} from 'lucide-react'
import OfflineMedia from './OfflineMedia'
import type { useBrandLibrary } from './useBrandLibrary'
import { mediaRoles, type MediaRole } from '../core/mediaRoles'
import { isStickerAsset } from '../core/stickers'
import { usedAssets } from '../core/document'
import { searchAssets, visualTags } from '../core/visual'
import type { Asset, Project } from '../core/types'
import { Icon, stamp } from './common'
import { SceneBrowser, type AppendScene } from './SceneBrowser'
import type { SceneAnalysis } from '../core/scenes'
import './visualSearch.css'

const BrandLibrary = lazy(() => import('./BrandLibrary'))
export type LibraryPage = 'assets' | 'stickers' | 'script' | 'versions'
interface Props {
  offline: Pick<React.ComponentProps<typeof OfflineMedia>, 'scan' | 'connect' | 'pause'>
  brand: ReturnType<typeof useBrandLibrary>
  project: Project
  pick: () => void
  add: (a: Asset) => void
  insert?: (a: Asset) => void
  overlay?: (a: Asset) => void
  locate: (a: Asset) => void
  setRole?: (a: Asset, role?: MediaRole) => void
  remove: (a: Asset) => void
  demo: () => void
  speech: () => void
  page: LibraryPage
  tab: (value: LibraryPage) => void
  children: ReactNode
  extra: () => void
  currentId?: string
  scenesOpen: boolean
  openSearch: (query: string) => void
  openScenes: () => void
  closeScenes: () => void
  appendScene?: AppendScene
}
export function Library({
  offline,
  brand,
  project: p,
  pick,
  add,
  insert,
  overlay,
  locate,
  remove,
  setRole,
  demo,
  speech,
  page,
  tab,
  children,
  extra,
  currentId,
  scenesOpen,
  openSearch,
  openScenes,
  closeScenes,
  appendScene,
}: Props) {
  const [shared, showShared] = useState(false)
  useEffect(() => {
    if (page !== 'assets') showShared(false)
  }, [page])
  const [query, search] = useState(''),
    [list, setList] = useState(false)
  const [filter, setFilter] = useState('全部')
  const [tag, setTag] = useState('')
  const [source, setSource] = useState<string>()
  const grid = useRef<HTMLDivElement>(null)
  const inferred = useMemo(() => mediaRoles({ ...p, mediaRoles: undefined }), [p])
  const roles = useMemo(() => (p.mediaRoles ? mediaRoles(p) : inferred), [p, inferred])
  const videos = useMemo(
    () =>
      p.assets.filter((a) => !a.offline && a.kind === 'video' && !a.still && roles.get(a.id) !== 'sticker'),
    [p.assets, roles],
  )
  const [analyses, remember] = useState<SceneAnalysis[]>([])
  useEffect(() => {
    remember((previous) =>
      previous.every((a) => videos.some((v) => v.id === a.assetId))
        ? previous
        : previous.filter((a) => videos.some((v) => v.id === a.assetId)),
    )
  }, [videos])
  const used = useMemo(() => usedAssets(p), [p])
  const pictures = useMemo(() => p.assets.filter((a) => a.visual), [p.assets])
  const tags = useMemo(() => new Set(pictures.flatMap((a) => a.visual!.tags)), [pictures])
  const reference = pictures.find((a) => a.id === source)
  const selected = pictures.find((a) => a.id === currentId)
  const visible = useMemo(
    () => searchAssets(p.assets, query, filter, tag, reference),
    [p.assets, query, filter, tag, reference],
  )
  useEffect(() => {
    if (source && !reference) setSource(undefined)
    if (tag && !tags.has(tag)) setTag('')
  }, [source, reference, tag, tags])
  useEffect(() => {
    if (grid.current) grid.current.scrollTop = 0
  }, [query, tag, source, filter])
  function similar(a: Asset) {
    search('')
    setFilter('全部')
    setTag('')
    setSource(a.id)
  }
  return (
    <section className="library pane">
      <header className="library-tabs">
        <button className={page === 'assets' ? 'tab active' : 'tab'} onClick={() => tab('assets')}>
          <FolderOpen />
          素材
        </button>
        <button className={page === 'stickers' ? 'tab active' : 'tab'} onClick={() => tab('stickers')}>
          <Sticker />
          贴纸
        </button>
        <button className={page === 'script' ? 'tab active' : 'tab'} onClick={() => tab('script')}>
          <Captions />
          逐字稿
        </button>
        <button className={page === 'versions' ? 'tab active' : 'tab'} onClick={() => tab('versions')}>
          <Layers />
          方案
        </button>
      </header>
      {page === 'assets' && (
        <div className="media-scope" role="group" aria-label="素材范围">
          <button aria-pressed={!shared} onClick={() => showShared(false)}>
            当前工程
          </button>
          <button
            aria-pressed={shared}
            onClick={() => {
              showShared(true)
              void brand.update({ action: 'list' })
            }}
          >
            品牌库
          </button>
        </div>
      )}
      {page === 'assets' && !shared && (
        <OfflineMedia assets={p.assets.filter((a) => a.offline)} disabled={!setRole} {...offline} />
      )}
      {page !== 'assets' ? (
        children
      ) : shared ? (
        <Suspense fallback={<span role="status">打开品牌库…</span>}>
          <BrandLibrary
            assets={p.assets.filter((a) => !a.offline)}
            items={brand.items}
            disabled={brand.busy || !setRole}
            update={brand.update}
            useItem={brand.useItem}
            roles={roles}
          />
        </Suspense>
      ) : (
        <>
          <div className="asset-controls">
            <button className="import" onClick={pick}>
              <Upload />
              导入素材
            </button>
            {!!p.sequence.length && (
              <button className="broll-add" title="只加入素材库，不追加到主轨" onClick={extra}>
                <Clapperboard />
                导入补充画面或配乐
              </button>
            )}
            {!!p.assets.length && (
              <div className="search">
                <Search />
                <input
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && videos.length) {
                      e.preventDefault()
                      openSearch(query)
                    }
                  }}
                  aria-label="搜索素材"
                  placeholder={pictures.length ? '文件名、颜色…' : '搜索素材'}
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                {!!videos.length && !query && (
                  <button
                    className="media-search-entry"
                    aria-label="跨素材搜索"
                    title="跨素材搜索镜头和台词"
                    onClick={() => openSearch(query)}
                  >
                    镜头与台词
                  </button>
                )}
                {!!videos.length && query && (
                  <button
                    className="media-search-entry"
                    aria-label="跨素材搜索"
                    title="按回车跨素材搜索镜头和台词"
                    onClick={() => openSearch(query)}
                  >
                    <ScanSearch />
                  </button>
                )}
                {query && (
                  <Icon title="清空搜索" onClick={() => search('')}>
                    <X />
                  </Icon>
                )}
              </div>
            )}
            {(pictures.length > 0 || videos.length > 0) && (
              <div className="visual-search">
                {!!pictures.length && (
                  <select
                    aria-label="按画面筛选"
                    title="按本地缩略图的颜色、明暗和反差筛选"
                    value={tag}
                    onChange={(e) => {
                      setTag(e.target.value)
                      if (filter === '音频') setFilter('全部')
                    }}
                  >
                    <option value="">画面筛选</option>
                    {visualTags
                      .filter((v) => tags.has(v))
                      .map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                  </select>
                )}
                {reference ? (
                  <div className="similar-source">
                    <span title={'按缩略图色彩与构图排序 · ' + reference.name}>相似 · {reference.name}</span>
                    <Icon title="取消相似排序" onClick={() => setSource(undefined)}>
                      <X />
                    </Icon>
                  </div>
                ) : selected && pictures.length > 1 ? (
                  <button
                    title={'查找与选中缩略图相似的镜头 · ' + selected.name}
                    onClick={() => similar(selected)}
                  >
                    <ScanSearch />
                    找相似
                  </button>
                ) : null}
                {!!videos.length && (
                  <button
                    className="scene-entry"
                    title="本机分析视频切镜，查找并追加场景"
                    onClick={openScenes}
                  >
                    场景检索
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="filters">
            {['全部', '视频', '图片', '音频'].map((f) => (
              <button
                key={f}
                className={filter === f ? 'on' : ''}
                onClick={() => {
                  if (f === '音频') {
                    setTag('')
                    setSource(undefined)
                  }
                  setFilter(f)
                }}
              >
                {f}
              </button>
            ))}
            <small>{visible.length} 项</small>
            <Icon title={list ? '网格视图' : '列表视图'} onClick={() => setList(!list)}>
              {list ? <Grid2X2 /> : <List />}
            </Icon>
          </div>
          <div className={'assets' + (list ? ' list' : '')} ref={grid}>
            {visible.map((a) => (
              <div
                key={a.id}
                className={'asset' + (a.id === currentId ? ' selected' : '')}
                title={
                  a.name +
                  ' · ' +
                  (a.width
                    ? a.width + ' × ' + a.height + ' · ' + (a.still ? '静态图片' : a.fps.toFixed(1) + ' fps')
                    : '音频') +
                  (a.visual?.tags.length ? '\n缩略图 · ' + a.visual.tags.join(' · ') : '')
                }
              >
                <button
                  onClick={() => locate(a)}
                  draggable={a.kind === 'video' && !!insert}
                  onDragStart={(e) => {
                    if (a.kind !== 'video' || !insert) return
                    e.dataTransfer.effectAllowed = 'copy'
                    e.dataTransfer.setData('application/x-cutflow-asset', a.id)
                  }}
                >
                  <div className="thumb" style={{ backgroundImage: a.poster ? 'url(' + a.poster + ')' : '' }}>
                    {!a.poster && (a.still ? <ImageIcon /> : a.kind === 'video' ? <Film /> : <AudioLines />)}
                    <small>
                      {a.still && <ImageIcon aria-label="图片" />}
                      {stamp(a.duration, false)}
                    </small>
                  </div>
                  <span>
                    {a.offline && '离线 · '}
                    {roles.get(a.id) === 'sticker'
                      ? '贴纸 · '
                      : a.kind === 'video' && !p.sequence.includes(a.id) && roles.get(a.id) !== 'main'
                        ? '补充 · '
                        : ''}
                    {a.name}
                  </span>
                </button>
                <Icon
                  title={a.kind === 'video' ? '追加到时间线' : '在播放头处添加配乐'}
                  onClick={() => add(a)}
                >
                  <Plus />
                </Icon>
                {a.kind === 'video' && insert && (
                  <Icon
                    className="insert-asset"
                    title="插入到播放头 · 也可拖动素材到主轨"
                    onClick={() => insert(a)}
                  >
                    <PanelLeftOpen />
                  </Icon>
                )}
                {a.kind === 'video' && overlay && (
                  <Icon className="overlay-asset" title="叠加到视频轨" onClick={() => overlay(a)}>
                    <PictureInPicture2 />
                  </Icon>
                )}
                {a.visual && pictures.length > 1 && (
                  <Icon className="similar-asset" title="查找相似镜头" onClick={() => similar(a)}>
                    <ScanSearch />
                  </Icon>
                )}
                {a.kind === 'video' && (
                  <select
                    aria-label={'素材用途 · ' + a.name}
                    title="设置自动匹配和批量导出的用途，不改变时间线"
                    className="asset-role"
                    disabled={!setRole}
                    value={p.mediaRoles?.[a.id] ?? ''}
                    onChange={(e) => setRole?.(a, (e.target.value || undefined) as MediaRole | undefined)}
                  >
                    <option value="">
                      自动 ·{' '}
                      {inferred.get(a.id) === 'main'
                        ? '主画面'
                        : inferred.get(a.id) === 'sticker'
                          ? '贴纸'
                          : '补充'}
                    </option>
                    <option value="main">主画面</option>
                    <option value="broll">补充镜头</option>
                    {isStickerAsset(a) && <option value="sticker">贴纸</option>}
                  </select>
                )}
                {!used.has(a.id) && (
                  <Icon title="从素材库移除，保留原文件" className="remove-asset" onClick={() => remove(a)}>
                    <X />
                  </Icon>
                )}
              </div>
            ))}
          </div>
          {!visible.length && (
            <div className="no-files">{p.assets.length ? '没有匹配的素材' : '素材导入后会显示在这里'}</div>
          )}
          {!p.assets.length && (
            <div className="example-set">
              <button className="example" onClick={speech}>
                <Captions />
                试用口播样例
              </button>
              <button className="example" onClick={demo}>
                <Film />
                打开示例工程
              </button>
            </div>
          )}
        </>
      )}
      {scenesOpen && videos.length > 0 && (
        <SceneBrowser
          videos={videos}
          currentId={currentId}
          close={closeScenes}
          append={appendScene}
          analyses={analyses}
          remember={remember}
        />
      )}
    </section>
  )
}
