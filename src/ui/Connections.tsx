import { useEffect, useState } from 'react'
import type {
  Connection,
  ConnectionCommand,
  ConnectionDraft,
  ConnectionKind,
  RemoteTool,
} from '../core/connections'
import type { Asset } from '../core/types'

const empty: ConnectionDraft = { id: '', kind: 'tts', title: '', url: '', voice: 'alloy', model: '' }
export function Connections({
  add,
  perform,
  dirty,
}: {
  add: (asset: Asset) => boolean
  perform: (title: string, work: () => Promise<void>) => Promise<void>
  dirty: (value: boolean) => void
}) {
  const api = window.cutflow
  const [entries, list] = useState<Connection[]>([])
  const [draft, edit] = useState(empty)
  const [tools, discover] = useState<RemoteTool[]>([])
  const [name, choose] = useState('')
  const [input, type] = useState('')
  const [prompt, instruct] = useState('')
  const [output, display] = useState('')
  const [changed, setChanged] = useState(false)
  const selected = entries.find((c) => c.id === draft.id)
  const tool = tools.find((t) => t.name === name)
  function update(v: Partial<ConnectionDraft>) {
    edit({ ...draft, ...v })
    setChanged(true)
    dirty(true)
    display('')
  }
  function pick(entry?: Connection) {
    if (entry) {
      const { id, title, kind, url, voice, model } = entry
      edit({ id, title, kind, url, voice, model })
    } else edit(empty)
    setChanged(false)
    dirty(false)
    discover([])
    choose('')
    display('')
    type(entry?.kind === 'tts' ? '' : '{}')
    instruct('')
  }
  function request(command: ConnectionCommand) {
    const isCall = command.action === 'invoke' || command.action === 'tools'
    void perform(isCall ? '正在调用服务' : '正在更新连接', async () => {
      display('')
      const result = await api.connections(command)
      list(result.entries)
      if (command.action === 'save') {
        pick(result.entries.find((c) => c.id === command.value.id) ?? result.entries.at(-1))
        display('连接已保存。')
      } else if (command.action === 'remove') pick()
      else if (command.action === 'list') pick(result.entries[0])
      else if (result.tools) {
        discover(result.tools)
        choose(result.tools[0]?.name ?? '')
        type('{}')
        display('已读取 ' + result.tools.length + ' 个工具。')
      } else if (result.asset)
        display((add(result.asset) ? '已保存并加入素材库' : '已保存，请手动导入') + ' · ' + result.file)
      else if (result.output) display(result.output)
    })
  }
  useEffect(() => request({ action: 'list' }), [])
  function propose() {
    void perform('正在生成工具参数', async () => {
      const response = (await api.intelligence('arguments', {
        request: prompt,
        tool: tool?.name ?? draft.title,
        description: tool?.description,
        schema: tool?.schema ?? input,
      })) as { arguments?: unknown }
      const obj = response.arguments
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || JSON.stringify(obj).length > 60000)
        throw Error('模型没有返回可用的工具参数')
      type(JSON.stringify(obj, null, 2))
      display('请核对参数后再发送。')
    })
  }
  const tts = draft.kind === 'tts',
    mcp = draft.kind === 'mcp'
  return (
    <div className="connections">
      <p>语音识别和剪辑模型在各自的分类配置。这里可添加配音、JSON 接口或 MCP 工具。连接单独保存。</p>
      <label>
        已存连接
        <select
          value={draft.id}
          onChange={(e) => {
            if (!changed || window.confirm('放弃未保存的连接修改？'))
              pick(entries.find((c) => c.id === e.target.value))
          }}
        >
          <option value="">＋ 新建连接</option>
          {entries.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title} · {c.kind.toUpperCase()}
            </option>
          ))}
        </select>
      </label>
      <div className="connection-fields">
        <label>
          连接名称
          <input value={draft.title} onChange={(e) => update({ title: e.target.value })} maxLength={70} />
        </label>
        <label>
          接口类型
          <select value={draft.kind} onChange={(e) => update({ kind: e.target.value as ConnectionKind })}>
            <option value="tts">语音合成 · MP3</option>
            <option value="json">JSON POST</option>
            <option value="mcp">MCP · Streamable HTTP</option>
          </select>
        </label>
      </div>
      <label>
        服务地址
        <input
          placeholder={tts ? 'https://…/v1/audio/speech' : mcp ? 'https://…/mcp' : 'https://…/api'}
          value={draft.url}
          onChange={(e) => update({ url: e.target.value })}
        />
      </label>
      {tts && (
        <div className="connection-fields">
          <label>
            配音模型
            <input
              placeholder="输入模型标识"
              value={draft.model}
              onChange={(e) => update({ model: e.target.value })}
            />
          </label>
          <label>
            音色
            <input value={draft.voice} onChange={(e) => update({ voice: e.target.value })} />
          </label>
        </div>
      )}
      <label>
        Bearer 密钥（可选）
        <input
          type="password"
          autoComplete="new-password"
          value={draft.key ?? ''}
          placeholder={selected?.hasKey && draft.key !== null ? '已保存，留空保留' : '无密钥'}
          onChange={(e) => update({ key: e.target.value || undefined })}
        />
      </label>
      {selected?.hasKey && (
        <button className="pref-link" onClick={() => update({ key: draft.key === null ? undefined : null })}>
          {draft.key === null ? '保留原密钥' : '移除连接密钥'}
        </button>
      )}
      <div className="pref-line">
        <button
          className="primary"
          disabled={!changed || !draft.url || !draft.title}
          onClick={() => request({ action: 'save', value: draft })}
        >
          保存连接
        </button>
        {selected && (
          <button
            className="secondary"
            onClick={() => {
              if (window.confirm('删除该连接和保存的密钥？')) request({ action: 'remove', id: draft.id })
            }}
          >
            删除连接
          </button>
        )}
      </div>
      {selected && !changed && (
        <div className="pref-box">
          {mcp && (
            <>
              <button className="secondary" onClick={() => request({ action: 'tools', id: draft.id })}>
                读取 MCP 工具
              </button>
              {!!tools.length && (
                <label>
                  工具
                  <select
                    value={name}
                    onChange={(e) => {
                      choose(e.target.value)
                      type('{}')
                      display('')
                    }}
                  >
                    {tools.map((t) => (
                      <option key={t.name}>{t.name}</option>
                    ))}
                  </select>
                </label>
              )}
              {tool && (
                <details>
                  <summary>查看工具说明与参数</summary>
                  <p>{tool.description}</p>
                  <pre>{tool.schema}</pre>
                </details>
              )}
            </>
          )}
          {(!mcp || tool) && (
            <>
              {!tts && (
                <>
                  <label>
                    让剪辑模型拟定参数（可选）
                    <input maxLength={2000} value={prompt} onChange={(e) => instruct(e.target.value)} />
                  </label>
                  <button className="secondary" disabled={!prompt.trim()} onClick={propose}>
                    生成参数草稿
                  </button>
                  <p>
                    {mcp
                      ? '将发送需求和工具定义给剪辑模型。'
                      : '将发送需求、连接名称和下方 JSON 示例给剪辑模型。'}
                    生成后仍需确认调用。
                  </p>
                </>
              )}
              <label>
                {tts ? '配音文案' : '请求参数 · JSON 对象'}
                <textarea
                  maxLength={tts ? 4096 : 64000}
                  rows={4}
                  value={input}
                  onChange={(e) => type(e.target.value)}
                />
              </label>
              <button
                className="primary"
                disabled={!input.trim()}
                onClick={() => request({ action: 'invoke', id: draft.id, tool: tool?.name, input })}
              >
                {tts ? '生成配音并导入' : mcp ? '调用所选工具' : '发送请求'}
              </button>
            </>
          )}
          {output && <pre aria-label="服务结果">{output}</pre>}
        </div>
      )}
    </div>
  )
}
