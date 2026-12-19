import { useMemo, useState, type ReactNode } from 'react'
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
  Search,
  Upload,
  X,
} from 'lucide-react'
import { usedAssets } from '../core/document'
import type { Asset, Project } from '../core/types'
import { Icon, stamp } from './common'

interface Props {
  project: Project
  pick: () => void
  add: (a: Asset) => void
  insert?: (a: Asset) => void
  overlay?: (a: Asset) => void
  locate: (a: Asset) => void
  remove: (a: Asset) => void
  demo: () => void
  speech: () => void
  page: 'assets' | 'script' | 'versions'
  tab: (value: 'assets' | 'script' | 'versions') => void
  children: ReactNode
  extra: () => void
  currentId?: string
}
export function Library({
  project: p,
  pick,
  add,
  insert,
  overlay,
  locate,
  remove,
  demo,
  speech,
  page,
  tab,
  children,
  extra,
  currentId,
}: Props) {
  const [query, search] = useState(''),
    [list, setList] = useState(false)
  const [filter, setFilter] = useState('全部')
  const used = useMemo(() => usedAssets(p), [p])
  const visible = p.assets.filter(
    (a) =>
      (filter === '全部' || filter === (a.still ? '图片' : a.kind === 'video' ? '视频' : '音频')) &&
      a.name.toLowerCase().includes(query.toLowerCase()),
  )
  return (
    <section className="library pane">
      <header className="library-tabs">
        <button className={page === 'assets' ? 'tab active' : 'tab'} onClick={() => tab('assets')}>
          <FolderOpen />
          素材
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
      {page !== 'assets' ? (
        children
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
                <input placeholder="搜索素材" value={query} onChange={(e) => search(e.target.value)} />
                {query && (
                  <Icon title="清空搜索" onClick={() => search('')}>
                    <X />
                  </Icon>
                )}
              </div>
            )}
          </div>
          <div className="filters">
            {['全部', '视频', '图片', '音频'].map((f) => (
              <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
                {f}
              </button>
            ))}
            <small>{visible.length} 项</small>
            <Icon title={list ? '网格视图' : '列表视图'} onClick={() => setList(!list)}>
              {list ? <Grid2X2 /> : <List />}
            </Icon>
          </div>
          <div className={'assets' + (list ? ' list' : '')}>
            {visible.map((a) => (
              <div
                key={a.id}
                className={'asset' + (a.id === currentId ? ' selected' : '')}
                title={
                  a.name +
                  ' · ' +
                  (a.width
                    ? a.width + ' × ' + a.height + ' · ' + (a.still ? '静态图片' : a.fps.toFixed(1) + ' fps')
                    : '音频')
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
                    {a.kind === 'video' && !p.sequence.includes(a.id) ? '补充 · ' : ''}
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
    </section>
  )
}
