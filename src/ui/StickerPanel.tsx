import { useEffect, useMemo, useState } from 'react'
import { Heart, Plus, Search, Sticker, Upload, X } from 'lucide-react'
import type { Asset } from '../core/types'
import { isStickerAsset } from '../core/stickers'
import { stickerCatalog, stickerFile } from '../core/stickerCatalog'
import {
  packagedSticker,
  saveStickers,
  stickerId,
  stickerMime,
  storedStickers,
  type PlaceSticker,
} from './stickerPlacement'
import { Icon } from './common'
import './stickerPanel.css'

const art = import.meta.glob<string>('../../resources/stickers/*.{png,gif}', {
  query: '?url',
  import: 'default',
  eager: true,
})
const artwork = (file: string) => art['../../resources/stickers/' + file]
const filters = ['全部', '动态', '静态', '收藏', '最近'] as const
interface Item {
  key: string
  name: string
  thumb?: string
  animation?: string
  asset?: Asset
}
function catalog(assets: Asset[]) {
  const imported = new Map<string, Item>()
  const bundled = new Map<string, Asset>()
  for (const asset of assets) {
    if (!isStickerAsset(asset)) continue
    const stock = packagedSticker(asset)
    if (stock) {
      bundled.set(stock.key, asset)
      continue
    }
    const key = stickerId(asset)
    if (!imported.has(key))
      imported.set(key, {
        key,
        asset,
        name: asset.name,
        thumb: asset.imageUrl || asset.poster,
        animation: asset.gif ? 'cutmedia://local/gif-' + asset.id : undefined,
      })
  }
  const designs = stickerCatalog.map((entry) => ({
    key: entry.key,
    name: entry.name,
    thumb: artwork(entry.key + '.png'),
    asset: bundled.get(entry.key),
    animation: entry.gif ? artwork(stickerFile(entry)) : undefined,
  }))
  return [...imported.values(), ...designs]
}

type Props = {
  assets: Asset[]
  place?: PlaceSticker
  active?: string
  ready: boolean
  disabled: boolean
  pick: () => Promise<void>
  video: () => void
  toEdit?: () => void
}
export default function StickerPanel({ assets, active, place, ready, disabled, pick, video, toEdit }: Props) {
  const [query, search] = useState('')
  const [filter, choose] = useState<(typeof filters)[number]>('全部')
  const [hover, show] = useState('')
  const [favorites, setFavorites] = useState(() => storedStickers('favorites'))
  const [recent, setRecent] = useState(() => storedStickers('recent'))
  const items = useMemo(() => catalog(assets), [assets])
  const local = items.filter((a) => a.key.startsWith('asset:'))
  const term = query.trim().toLowerCase()
  const visible = items.filter((a) => {
    if (
      term &&
      ![a.name, a.animation ? 'GIF 动态' : '静态', a.asset?.name ?? ''].join(' ').toLowerCase().includes(term)
    )
      return false
    if (filter === '动态') return !!a.animation
    if (filter === '静态') return !a.animation
    if (filter === '收藏') return favorites.includes(a.key)
    if (filter === '最近') return recent.includes(a.key)
    return true
  })
  useEffect(() => {
    function reload() {
      setRecent(storedStickers('recent'))
    }
    window.addEventListener('cutflow-stickers', reload)
    return () => window.removeEventListener('cutflow-stickers', reload)
  }, [])
  useEffect(() => {
    if (local.length) {
      search('')
      choose('全部')
    }
  }, [local.length])
  function toggle(key: string) {
    const next = favorites.includes(key) ? favorites.filter((k) => k !== key) : [key, ...favorites]
    setFavorites(next)
    saveStickers('favorites', next)
  }
  function group(title: string, list: Item[]) {
    if (!list.length) return null
    return (
      <section className="sticker-group" key={title}>
        <h3>
          {title}
          <small>{list.length}</small>
        </h3>
        <div className="sticker-grid">
          {list.map(({ key, name, animation, thumb, asset }) => {
            const marked = favorites.includes(key)
            return (
              <div
                className={'sticker-tile' + (asset && asset.id === active ? ' active' : '')}
                key={key}
                onMouseEnter={() => show(key)}
                onMouseLeave={() => show('')}
              >
                <button
                  className="sticker-add"
                  title={ready ? '添加贴纸 · ' + name : '请先在主轨添加画面'}
                  aria-label={'添加贴纸 ' + name}
                  disabled={disabled || !place}
                  draggable={ready && !disabled}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(stickerMime, key)
                    e.dataTransfer.effectAllowed = 'copy'
                  }}
                  onDragEnd={() =>
                    document
                      .querySelectorAll('[data-sticker-target]')
                      .forEach((e) => e.removeAttribute('data-sticker-target'))
                  }
                  onFocus={() => show(key)}
                  onBlur={() => show('')}
                  onClick={() => place?.(key)}
                >
                  <div className="sticker-art">
                    {thumb || animation ? (
                      <img
                        src={hover === key && animation ? animation : thumb || animation}
                        loading="lazy"
                        draggable={false}
                        alt=""
                      />
                    ) : (
                      <Sticker />
                    )}
                    {animation && <small>GIF</small>}
                    {ready && (
                      <span className="sticker-plus">
                        <Plus />
                      </span>
                    )}
                  </div>
                  <span title={name}>{name}</span>
                </button>
                <Icon
                  className="sticker-favorite"
                  title={(marked ? '取消收藏 ' : '收藏 ') + name}
                  aria-pressed={marked}
                  onClick={() => toggle(key)}
                >
                  <Heart fill={marked ? 'currentColor' : 'none'} />
                </Icon>
              </div>
            )
          })}
        </div>
      </section>
    )
  }
  return (
    <section className="sticker-browser" aria-label="贴纸库">
      <div className="sticker-tools">
        <button className="import" disabled={disabled} onClick={pick}>
          <Upload />
          导入贴纸
        </button>
        <div className="search">
          <Search />
          <input
            type="search"
            aria-label="搜索贴纸"
            placeholder="搜索贴纸"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <Icon title="清空搜索" onClick={() => search('')}>
              <X />
            </Icon>
          )}
        </div>
        <div className="filters" role="group" aria-label="筛选贴纸">
          {filters.map((f) => (
            <button
              key={f}
              className={filter === f ? 'on' : ''}
              aria-pressed={filter === f}
              onClick={() => choose(f)}
            >
              {f}
            </button>
          ))}
        </div>
      </div>
      <div className="sticker-results" key={filter + query}>
        {!ready && (
          <button className="sticker-tip" disabled={disabled} onClick={toEdit ?? video}>
            {toEdit ? '切回成片添加贴纸' : '先添加主轨画面'}
            <Plus />
          </button>
        )}
        {filter === '最近' ? (
          group(
            '最近使用',
            visible.sort((a, b) => recent.indexOf(a.key) - recent.indexOf(b.key)),
          )
        ) : (
          <>
            {group(
              '项目贴纸',
              visible.filter((a) => a.key.startsWith('asset:')),
            )}
            {group(
              '内置贴纸',
              visible.filter((a) => !a.key.startsWith('asset:')),
            )}
          </>
        )}
        {!visible.length && (
          <div className="sticker-empty">
            <Sticker />
            <p>
              {term
                ? '没有匹配的贴纸'
                : filter === '收藏'
                  ? '点贴纸右上角的心形收藏'
                  : filter === '最近'
                    ? '用过的贴纸会出现在这里'
                    : '暂无贴纸'}
            </p>
          </div>
        )}
      </div>
      <small className="sticker-help">
        {ready ? '点击添加，或拖到画面、时间线上' : '支持 GIF、PNG、JPEG 和静态 WebP'}
      </small>
    </section>
  )
}
