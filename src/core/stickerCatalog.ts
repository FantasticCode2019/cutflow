import type { Asset } from './types'
import { isStickerAsset } from './stickers'

// Both processes resolve the same fixed catalog. A renderer sends only an ID.
export const stickerCatalog = [
  {
    key: 'heart',
    fingerprint: 'ce2547b9186c27274d23eed2ca968da321b0e51d92f2f98b3a69077b8d80d424',
    name: '心跳',
    gif: true,
  },
  {
    key: 'pointer',
    fingerprint: '7dce0a2518af7f3a9cbf6a85b141c930831268369ee099051bbb6bb3547bd079',
    name: '指向箭头',
    gif: true,
  },
  {
    key: 'spark',
    fingerprint: '82ddbe7507c3eb0972372019b579bff1012135a0fde33abcf55a82d61d34ea6a',
    name: '闪闪发光',
    gif: true,
  },
  {
    key: 'smile',
    fingerprint: '9052d74e35585ece4d41ecd0c265a869e4900e3647061d3c71e381823e7f4f9c',
    name: '摇摆笑脸',
    gif: true,
  },
  {
    key: 'bolt',
    fingerprint: 'd5a05ceea33decbee6ef07814c01f1a19a9d164a9c0414bea146f7110a8083b4',
    name: '闪电',
  },
  {
    key: 'check',
    fingerprint: '86cee8f5f62f3d56bb12c7cea10f6e8d3e3ba700892fa01f8a26d495a1ee2ee5',
    name: '对勾',
  },
  {
    key: 'pin',
    fingerprint: '15705772563f0e95248fcf8597a892fbfd6a2b872658b93d8fee832e5260b5fc',
    name: '地点标记',
  },
  {
    key: 'star',
    fingerprint: '577067706f94dc858b0db345c1721826619849ea49b9c17f7a04cbbba3d8e2e3',
    name: '星星',
  },
  {
    key: 'bubble',
    fingerprint: '7708026b3ea7a17bdd79a25463ea2b7c859952cc3ab111939a1e371cdc1b3c5f',
    name: '对话气泡',
  },
  {
    key: 'ring',
    fingerprint: '700caf5b4ef8d9d55c6591cd71bb617152caa814f67a79d1a519fd8d12b50510',
    name: '手绘圈',
  },
  {
    key: 'burst',
    fingerprint: 'eab246ef628991bea78aff71116fdc359edb60de5537feabe68529782bbc011a',
    name: '注意',
  },
  {
    key: 'crown',
    fingerprint: '0980f38d9ed30b7a9b9d91cebb80f445f921c435272fcd057ae3921aaaa9799d',
    name: '皇冠',
  },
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

// A portable project uses numbered filenames. Identify designs by the
// media fingerprint even after a move, without treating a user import as
// an installation-owned asset in the sticker panel.
export function matchingSticker(a: Asset) {
  if (isStickerAsset(a) && a.fingerprint)
    return stickerCatalog.find((entry) => entry.fingerprint === a.fingerprint)
}
