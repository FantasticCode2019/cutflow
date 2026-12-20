import { roleNames, type MediaRole } from './mediaRoles'

export type BrandMode = 'copy' | 'reference'
export type BrandItem = {
  id: string
  name: string
  mode: BrandMode
  tags: string[]
  kind: 'video' | 'audio'
  still?: boolean
  gif?: boolean
  duration: number
  role?: MediaRole
  fingerprint: string
  poster?: string
  offline: boolean
}

export type BrandCommand =
  | { action: 'list' }
  | { action: 'add'; assetId?: string; mode: BrandMode; tags?: string[]; role?: MediaRole }
  | { action: 'edit'; id: string; tags: string[]; role?: MediaRole }
  | { action: 'remove' | 'relink'; id: string }

const digest = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const mode = (v: unknown) => v === 'copy' || v === 'reference'
const role = (v: unknown) => v === undefined || (typeof v === 'string' && Object.hasOwn(roleNames, v))
const tags = (v: unknown) =>
  Array.isArray(v) &&
  v.length <= 32 &&
  Array.from(v).every((s) => typeof s === 'string' && s.trim() && s.length <= 64 && !/\p{Cc}/u.test(s))
const exact = (v: object, fields: string[]) => Object.keys(v).every((key) => fields.includes(key))

// No command accepts a path, including a request to relocate an offline item.
export function isBrandCommand(value: unknown): value is BrandCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'action'))
    return false
  const v = value as Record<string, unknown>
  switch (v.action) {
    case 'list':
      return exact(v, ['action'])
    case 'add':
      return (
        exact(v, ['action', 'assetId', 'mode', 'tags', 'role']) &&
        (v.assetId === undefined || (typeof v.assetId === 'string' && /^[\w-]{1,128}$/.test(v.assetId))) &&
        mode(v.mode) &&
        role(v.role) &&
        (v.tags === undefined || tags(v.tags))
      )
    case 'edit':
      return exact(v, ['action', 'id', 'tags', 'role']) && digest(v.id) && tags(v.tags) && role(v.role)
    case 'remove':
    case 'relink':
      return exact(v, ['action', 'id']) && digest(v.id)
    default:
      return false
  }
}

export function isBrandItem(value: unknown): value is BrandItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as BrandItem
  return (
    exact(v, [
      'id',
      'name',
      'mode',
      'tags',
      'kind',
      'still',
      'gif',
      'duration',
      'role',
      'fingerprint',
      'poster',
      'offline',
    ]) &&
    digest(v.id) &&
    digest(v.fingerprint) &&
    mode(v.mode) &&
    tags(v.tags) &&
    role(v.role) &&
    typeof v.name === 'string' &&
    !!v.name &&
    !/[\\/\0]/.test(v.name) &&
    (v.kind === 'audio' || v.kind === 'video') &&
    (v.still === undefined || v.still === true) &&
    (v.gif === undefined || v.gif === true) &&
    !(v.still && v.gif) &&
    (v.kind === 'video' || !(v.still || v.gif || v.role)) &&
    (v.role !== 'sticker' || !!(v.still || v.gif)) &&
    Number.isFinite(v.duration) &&
    v.duration > 0 &&
    typeof v.offline === 'boolean' &&
    (v.poster === undefined ||
      (typeof v.poster === 'string' &&
        v.poster.length <= 128 * 1024 &&
        /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(v.poster)))
  )
}

export const isBrandItems = (value: unknown): value is BrandItem[] =>
  Array.isArray(value) && Array.from(value).every(isBrandItem)

const fold = (s: string) => s.normalize('NFKC').trim().toLowerCase()

export function brandTags(values: string[]) {
  const unique = new Map<string, string>()
  for (const value of values) if (!unique.has(fold(value))) unique.set(fold(value), value.trim())
  const result = [...unique.values()]
  if (!tags(result)) throw Error('每项最多 32 个标签，每个标签限 64 个字符')
  return result
}

export function searchBrand(items: BrandItem[], query: string) {
  const terms = fold(query)
    .split(/[\s,，]+/)
    .filter(Boolean)
  if (!terms.length) return items
  return items.filter((item) => {
    const text = fold(
      [
        item.name,
        ...item.tags,
        item.role && roleNames[item.role],
        item.gif ? 'GIF 动态' : item.still ? '静态 图片' : item.kind === 'audio' ? '音频' : '视频',
        item.offline && '离线',
        item.mode === 'copy' ? '副本' : '引用',
      ]
        .filter(Boolean)
        .join(' '),
    )
    return terms.every((term) => text.includes(term))
  })
}
