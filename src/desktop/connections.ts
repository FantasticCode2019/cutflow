import { randomUUID } from 'node:crypto'
import type { Connection, ConnectionDraft, ConnectionKind } from '../core/connections'
import { loadConfig, writeConfig } from './modelSettings'
import { seal, unseal, type Vault } from './vault'

type Stored = Omit<Connection, 'hasKey'> & { token?: string }
function field(value: unknown, limit: number, optional = false) {
  if (
    typeof value !== 'string' ||
    (!optional && !value.trim()) ||
    value.length > limit ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    throw Error('请检查连接名称、模型、音色和地址')
  return value.trim()
}

export function serviceURL(kind: ConnectionKind, raw: string) {
  if (!['tts', 'json', 'mcp'].includes(kind) || /[\s?#\\]/.test(raw) || !URL.canParse(raw))
    throw Error('请输入完整服务地址，不要附带密钥或查询参数')
  const u = new URL(raw)
  if (
    u.username ||
    u.password ||
    !(
      u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    )
  )
    throw Error('仅支持 HTTPS 或本机 HTTP 服务')
  if (kind === 'tts' && ['/', '/v1', '/v1/'].includes(u.pathname)) u.pathname = '/v1/audio/speech'
  return u.href
}
function normalize(input: ConnectionDraft, id: string): Stored {
  if (!input || typeof input !== 'object') throw Error('连接配置无效')
  const { kind } = input
  return {
    id,
    kind,
    title: field(input.title, 70),
    url: serviceURL(kind, field(input.url, 2048)),
    model: field(input.model, 256, kind !== 'tts'),
    voice: field(input.voice, 150, kind !== 'tts'),
  }
}
const target = (v: Stored) => v.kind + ' ' + v.url
export class Connections {
  private busy = false
  constructor(
    private path: string,
    private vault: Vault,
  ) {}
  private async read() {
    const source = await loadConfig(this.path)
    let entries: Stored[]
    try {
      entries = JSON.parse(source || '[]')
      if (!Array.isArray(entries) || entries.length > 24) throw Error()
      entries = entries.map((v) => ({
        ...normalize(v, field(v.id, 64)),
        token: v.token ? field(v.token, 32768) : undefined,
      }))
    } catch {
      throw Error('连接配置不可读，请检查 connections.json')
    }
    return { source, entries }
  }
  async list(): Promise<Connection[]> {
    return (await this.read()).entries.map(({ token, ...rest }) => ({ ...rest, hasKey: !!token }))
  }
  async get(id: string) {
    const v = (await this.read()).entries.find((e) => e.id === id)
    if (!v) throw Error('未找到连接，请重新选择')
    return { ...v, key: v.token ? unseal(this.vault, target(v), v.token) : '' }
  }
  async change(id: string, input?: ConnectionDraft) {
    if (this.busy) throw Error('正在保存其他连接')
    this.busy = true
    try {
      const { source, entries } = await this.read()
      const index = entries.findIndex((v) => v.id === id)
      const old = entries[index]
      if ((id || !input) && !old) throw Error('连接已变化，请重新加载')
      if (input) {
        const v = normalize(input, id || randomUUID())
        if (input.key === undefined) {
          if (old?.token && target(old) !== target(v)) throw Error('地址或协议已变化，请重新输入或移除密钥')
          v.token = old?.token
        } else if (input.key !== null) {
          const key = field(input.key, 4096)
          if (/[^\x21-\x7e]/.test(key)) throw Error('请检查密钥')
          v.token = seal(this.vault, target(v), key)
        }
        if (old) entries[index] = v
        else entries.push(v)
      } else entries.splice(index, 1)
      if (entries.length > 24) throw Error('最多保存 24 个连接')
      const next = JSON.stringify(entries)
      if (Buffer.byteLength(next) > 1024 ** 2) throw Error('连接配置过大')
      await writeConfig(this.path, source, next)
    } finally {
      this.busy = false
    }
  }
}
