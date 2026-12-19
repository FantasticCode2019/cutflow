import type { RemoteTool } from '../core/connections'
import type { Connections } from './connections'

type Remote = Awaited<ReturnType<Connections['get']>>
const limit = 2 * 1024 ** 2
function headersFor(key: string) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (key) headers.set('Authorization', 'Bearer ' + key)
  return headers
}
async function request(url: string, signal: AbortSignal, headers: Headers, body?: object) {
  try {
    const r = await fetch(url, {
      method: body ? 'POST' : 'DELETE',
      body: body && JSON.stringify(body),
      headers,
      redirect: 'error',
      signal,
    })
    if (!r.ok) {
      await r.body?.cancel()
      throw Error(String(r.status))
    }
    return r
  } catch (e) {
    signal.throwIfAborted()
    const msg = (e as Error).message
    throw Error('外部服务请求失败' + (/^\d{3}$/.test(msg) ? ' · HTTP ' + msg : '，请检查服务地址及凭据'))
  }
}
export async function limitedBody(response: Response, bytes = limit, until?: (s: string) => boolean) {
  const reader = response.body?.getReader()
  if (!reader) throw Error('服务返回空响应')
  const chunks: Buffer[] = []
  let size = 0
  const decoder = new TextDecoder()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if ((size += value.length) > bytes) throw Error('服务响应超过大小限制')
      if (until) {
        if (until(decoder.decode(value, { stream: true }))) break
      } else chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks)
  } finally {
    void reader.cancel().catch(() => {})
  }
}
function object(data: string) {
  try {
    const v = JSON.parse(data)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
  } catch {}
  throw Error('请检查 JSON 对象格式')
}

export function parseArguments(value: string) {
  if (typeof value !== 'string' || value.length > 64000) throw Error('参数过长')
  return object(value)
}

export async function speechFile(remote: Remote, input: string, signal: AbortSignal) {
  if (!input.trim() || input.length > 4096) throw Error('请输入 1 到 4096 个字符')
  const { model, voice } = remote
  const res = await request(
    remote.url,
    AbortSignal.any([signal, AbortSignal.timeout(120000)]),
    headersFor(remote.key),
    { model, voice, input, response_format: 'mp3' },
  )
  const bytes = await limitedBody(res, 32 * 1024 ** 2)
  if (
    bytes.length < 32 ||
    !(bytes.subarray(0, 3).toString() === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224))
  )
    throw Error('配音服务没有返回 MP3 音频')
  return bytes
}
export async function jsonTool(remote: Remote, args: object, signal: AbortSignal) {
  const res = await request(
    remote.url,
    AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    headersFor(remote.key),
    args,
  )
  const raw = await limitedBody(res)
  try {
    return JSON.stringify(JSON.parse(raw.toString()), null, 2)
  } catch {
    throw Error('接口没有返回有效 JSON')
  }
}

const protocols = ['2025-11-25', '2025-06-18', '2025-03-26']
export async function mcpTool(
  remote: Remote,
  signal: AbortSignal,
  call?: { name: string; arguments: object },
) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(90000)])
  const headers = headersFor(remote.key)
  headers.set('Accept', 'application/json, text/event-stream')
  let seq = 0
  async function send(method: string, params?: object, notify = false) {
    const id = notify ? undefined : ++seq
    const r = await request(remote.url, timeout, headers, { jsonrpc: '2.0', id, method, params })
    if (notify) {
      await r.body?.cancel()
      return
    }
    if (method === 'initialize') {
      const session = r.headers.get('Mcp-Session-Id')
      if (session) {
        if (!/^[\x21-\x7E]{1,512}$/.test(session)) throw Error('MCP 会话标识无效')
        headers.set('Mcp-Session-Id', session)
      }
    }
    let reply
    if (r.headers.get('content-type')?.includes('text/event-stream')) {
      let pending = ''
      await limitedBody(r, limit, (chunk) => {
        pending += chunk
        const events = pending.split(/\r?\n\r?\n/)
        pending = events.pop()!
        for (const event of events) {
          const line = event
            .split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
            .join('\n')
          if (!line) continue
          const msg = object(line)
          if (msg.id === id && !msg.method) {
            reply = msg
            return true
          }
        }
        return false
      })
    } else reply = object((await limitedBody(r)).toString())
    if (
      reply?.jsonrpc !== '2.0' ||
      reply.id !== id ||
      reply.error ||
      !reply.result ||
      typeof reply.result !== 'object'
    )
      throw Error('MCP 响应无效或请求失败 · ' + method)
    return reply.result
  }
  try {
    const hello = await send('initialize', {
      protocolVersion: protocols[0],
      capabilities: {},
      clientInfo: { name: 'Cutflow', version: '0.12.0' },
    })
    if (!protocols.includes(hello.protocolVersion) || !hello.capabilities?.tools)
      throw Error('此 MCP 服务未提供兼容的工具能力')
    headers.set('MCP-Protocol-Version', hello.protocolVersion)
    await send('notifications/initialized', undefined, true)
    if (call) {
      if (!call.name || call.name.length > 160) throw Error('请选择 MCP 工具')
      const value = await send('tools/call', call)
      if (value.isError) throw Error('MCP 工具执行失败，请检查参数或服务权限')
      return { output: JSON.stringify(value.structuredContent ?? value.content ?? {}, null, 2) }
    }
    const tools: RemoteTool[] = []
    let cursor: string | undefined
    for (let i = 0; i < 20; i++) {
      const page = await send('tools/list', cursor ? { cursor } : {})
      if (!Array.isArray(page.tools)) throw Error('MCP 工具列表异常')
      for (const t of page.tools) {
        if (
          typeof t?.name !== 'string' ||
          !t.name ||
          t.name.length > 160 ||
          !t.inputSchema ||
          tools.length >= 256
        )
          throw Error('工具定义无效或超出 256 项')
        tools.push({
          name: t.name,
          description: String(t.description ?? '').slice(0, 1500),
          schema: JSON.stringify(t.inputSchema, null, 2).slice(0, 16000),
        })
      }
      if (!page.nextCursor) return { tools }
      if (typeof page.nextCursor !== 'string' || page.nextCursor === cursor) break
      cursor = page.nextCursor
    }
    throw Error('MCP 分页异常或工具过多')
  } finally {
    if (headers.has('Mcp-Session-Id')) {
      const end = await request(remote.url, AbortSignal.timeout(2500), headers).catch(() => null)
      await end?.body?.cancel().catch(() => {})
    }
  }
}
