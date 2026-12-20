import type { Asset } from './types'
import { isStickerAsset } from './stickers'

// Both processes resolve the same fixed catalog. A renderer sends only an ID.
export const stickerCatalog = [
  { key: 'heart', name: '心跳', gif: true },
  { key: 'pointer', name: '指向箭头', gif: true },
  { key: 'spark', name: '闪闪发光', gif: true },
  { key: 'smile', name: '摇摆笑脸', gif: true },
  { key: 'bolt', name: '闪电' },
  { key: 'check', name: '对勾' },
  { key: 'pin', name: '地点标记' },
  { key: 'star', name: '星星' },
  { key: 'bubble', name: '对话气泡' },
  { key: 'ring', name: '手绘圈' },
  { key: 'burst', name: '注意' },
  { key: 'crown', name: '皇冠' },
]

export const stickerFile = (entry: (typeof stickerCatalog)[number]) =>
  entry.key + (entry.gif ? '.gif' : '.png')

export function stickerEntry(key: string) {
  const item = stickerCatalog.find((a) => a.key === key)
  if (!item) throw Error('找不到内置贴纸')
  return item
}

export const stickerExtensions = ['png', 'gif', 'webp', 'jpg', 'jpeg']
export const stickerFilename = (name: string) =>
  stickerExtensions.includes(name.toLowerCase().split('.').at(-1) ?? '')

// Recognize both a desktop profile copy and a CLI reference to the bundled
// catalog. This is a display hint only. Media validity is checked on import.
export function packagedSticker(a: Asset) {
  if (!isStickerAsset(a)) return
  const path = a.path.replaceAll('\\', '/')
  if (/\/cutflow-stickers\/[a-f0-9]{20}\//i.test(path))
    return stickerCatalog.find((s) => a.name === s.name + (s.gif ? '.gif' : '.png'))
  if (/\/resources\/stickers\//i.test(path))
    return stickerCatalog.find((s) => path.endsWith('/stickers/' + stickerFile(s)))
}
