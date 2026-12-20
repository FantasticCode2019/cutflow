import { version } from '../../package.json'
import { mcpTools } from './mcpTools'
import { invalid, CliError } from './io'
import type { Args } from './args'

type Id = number | string
type Reply = (response: Record<string, unknown>) => void
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26']
const maxLine = 2 * 1024 * 1024

type Tool = Awaited<ReturnType<typeof mcpTools>>['tools'][number]
function toolError(tool: Tool, error: unknown) {
  // CLI messages may contain private paths, asset names or arbitrary input.
  // Only report locations supplied by the schema validator, never raw messages.
  if (!(error instanceof CliError) || error.code !== 'USAGE')
    return {
      isError: true,
      content: [{ type: 'text', text: '操作失败，请核对工作区、版本、参数和输出文件名' }],
    }
  const path =
    error.path &&
    (Object.hasOwn(tool.inputSchema.properties, error.path) ||
      (tool.name === 'cutflow_preview' && /^steps\[\d+\](?:\[\d+\]|\.[a-zA-Z_][\w-]*)*$/.test(error.path)))
      ? error.path
      : undefined
  const step = error.step
  const hint =
    tool.name === 'cutflow_schema'
      ? '请先用空参数查询目录，再按 section 和 name 查询详情'
      : tool.name === 'cutflow_preview' && (path === 'steps' || step)
        ? '请用 cutflow_schema 查询该步骤参数，并核对素材与时间范围'
        : '请核对工具参数和工作区相对路径'
  const text = [step && '第 ' + step + ' 步', path, '参数无效，' + hint].filter(Boolean).join(' · ')
  return {
    isError: true,
    content: [{ type: 'text', text }],
    structuredContent: { error: { code: 'USAGE', path, step } },
  }
}

// A local stdio session. No socket or service discovery, and no access to
// arbitrary CLI options. Parsing, lifecycle and cancellation stay isolated
// from individual tool implementations.
export async function serve(a: Args, signal: AbortSignal) {
  a.count(1)
  if (a.flag('json') || a.flag('progress') || a.optional('params'))
    invalid('MCP stdio 已使用 JSON-RPC，请去掉 --json、--progress、--params')
  const { tools, invoke } = await mcpTools(a)
  const send: Reply = (body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n')
  const error = (id: unknown, code: number, message: string) => send({ id, error: { code, message } })
  let phase: 'new' | 'initializing' | 'ready' = 'new'
  const active = new Map<Id, { ctrl: AbortController; promise: Promise<void> }>()
  function receive(line: string) {
    let request
    try {
      request = JSON.parse(line)
    } catch {
      return error(null, -32700, 'Parse error')
    }
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string')
      return error(null, -32600, 'Invalid request')
    const { id, method, params } = request
    if (id === undefined) {
      if (method === 'notifications/initialized' && phase === 'initializing') phase = 'ready'
      if (method === 'notifications/cancelled') active.get(params?.requestId)?.ctrl.abort()
      return
    }
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(null, -32600, 'Invalid request id')
    if (active.has(id)) return error(id, -32600, 'Duplicate id')
    if (method === 'ping') return send({ id, result: {} })
    if (method === 'initialize' && phase === 'new') {
      if (typeof params?.protocolVersion !== 'string') return error(id, -32602, 'Missing protocolVersion')
      phase = 'initializing'
      return send({
        id,
        result: {
          protocolVersion: protocols.includes(params.protocolVersion) ? params.protocolVersion : protocols[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'cutflow', version },
          instructions:
            '使用工作区相对路径。先读取工程，用 cutflow_schema 查询参数，再预演，经用户确认后另存或导出。',
        },
      })
    }
    if (phase !== 'ready') return error(id, -32002, 'Server not initialized')
    if (method === 'tools/list') return send({ id, result: { tools } })
    if (method !== 'tools/call') return error(id, -32601, 'Method not found')
    const tool = tools.find((t) => t.name === params?.name)
    if (!tool) return error(id, -32602, 'Unknown or disabled tool')
    if (active.size >= 4) return error(id, -32000, 'Too many active requests')
    const ctrl = new AbortController()
    const local = AbortSignal.any([signal, ctrl.signal])
    const promise = invoke(params.name, params.arguments === undefined ? {} : params.arguments, local)
      .then((result) => {
        const value = JSON.stringify(result)
        if (value.length > maxLine) throw Error('响应过大，请缩小范围')
        if (!local.aborted)
          send({ id, result: { content: [{ type: 'text', text: value }], structuredContent: result } })
      })
      .catch((e) => {
        if (local.aborted) return
        send({ id, result: toolError(tool, e) })
      })
      .finally(() => active.delete(id))
    active.set(id, { ctrl, promise })
  }
  let pending = Buffer.alloc(0),
    dropping = false
  const close = () => process.stdin.destroy()
  signal.addEventListener('abort', close, { once: true })
  try {
    for await (const chunk of process.stdin) {
      const data = Buffer.from(chunk)
      for (let start = 0; start < data.length;) {
        const end = data.indexOf(10, start)
        const part = data.subarray(start, end === -1 ? data.length : end)
        if (!dropping && pending.length + part.length > maxLine) {
          error(null, -32600, 'Message too large')
          dropping = true
          pending = Buffer.alloc(0)
        }
        if (!dropping) pending = Buffer.concat([pending, part])
        if (end < 0) break
        if (pending.length) receive(pending.toString('utf8'))
        pending = Buffer.alloc(0)
        dropping = false
        start = end + 1
      }
    }
    if (pending.length && !dropping) receive(pending.toString('utf8'))
  } finally {
    signal.removeEventListener('abort', close)
    await Promise.allSettled([...active.values()].map((job) => job.promise))
  }
}
