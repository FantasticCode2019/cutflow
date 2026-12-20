import { app, dialog, safeStorage } from 'electron'
import { join } from 'node:path'
import { open, unlink } from 'node:fs/promises'
import { Connections } from '../connections'
import { createIntelligence } from '../aiTasks'
import { reframePayload } from '../reframeFollow'
import { jsonTool, mcpTool, parseArguments, speechFile } from '../externalTools'
import type { ConnectionResult } from '../../core/connections'
import { checkDestination, type DesktopContext } from './context'

export function registerServices({ win, router, jobs, registry }: DesktopContext) {
  const store = new Connections(join(app.getPath('userData'), 'connections.json'), safeStorage)
  async function ask(message: string, detail: string) {
    const answer = await dialog.showMessageBox(win, {
      message,
      detail,
      type: 'question',
      buttons: ['取消', '确认发送'],
      cancelId: 0,
      defaultId: 0,
    })
    return answer.response === 1
  }
  const ai = createIntelligence(ask)
  router.handle('intelligence', (task, input) =>
    jobs.run('intelligence', async (s) => {
      const data =
        task === 'reframe' || task === 'tracking' ? await reframePayload(registry.assets, input, s) : input
      return ai(task, data, s)
    }),
  )
  router.handle('connections', async (command): Promise<ConnectionResult> => {
    if (command.action === 'save') await store.change(command.value.id, command.value)
    if (command.action === 'remove') await store.change(command.id)
    const entries = await store.list()
    if (command.action !== 'invoke' && command.action !== 'tools') return { entries }
    return jobs.run('connector', async (signal): Promise<ConnectionResult> => {
      const service = await store.get(command.id)
      const { url, kind, key } = service
      const list = command.action === 'tools'
      const input = list ? '' : command.input
      const name = list ? '' : command.tool
      if (list && kind !== 'mcp') throw Error('请选择 MCP 服务')
      const params = kind !== 'tts' && !list ? parseArguments(input) : undefined
      let file: string | undefined
      if (kind === 'tts') {
        const result = await dialog.showSaveDialog(win, {
          title: '保存配音并加入素材库',
          defaultPath: 'Cutflow-配音.mp3',
          filters: [{ name: 'MP3', extensions: ['mp3'] }],
        })
        if (result.canceled || !result.filePath) return { entries }
        file = result.filePath
        checkDestination(registry, file, '.mp3')
      }
      const description = list
        ? '读取 MCP 工具列表'
        : kind === 'tts'
          ? '生成配音'
          : kind === 'mcp'
            ? '调用 MCP 工具 ' + name
            : '发送 JSON 请求'
      signal.throwIfAborted()
      if (
        !(await ask(
          description + '？',
          url +
            '\n' +
            (kind === 'tts' ? service.model + ' · ' + service.voice + '\n' : '') +
            (key ? '使用已存密钥。' : '') +
            (list
              ? ''
              : '外部调用可能计费或修改远端数据，取消无法撤回已发送的请求。\n' +
                input.slice(0, 1500) +
                (input.length > 1500 ? '…（更多内容见输入框）' : '')),
        ))
      )
        throw Error('已取消发送')
      signal.throwIfAborted()
      if (kind === 'tts' && file) {
        // Reserve the file before sending any billable text.
        const saved = await open(file, 'wx', 0o600).catch(() => {
          throw Error('请选择可写的新文件名，已有文件不会被覆盖')
        })
        try {
          signal.throwIfAborted()
          const data = await speechFile(service, input, signal)
          signal.throwIfAborted()
          await saved.writeFile(data, { signal })
          await saved.close()
        } catch (e) {
          await saved.close().catch(() => {})
          await unlink(file).catch(() => {})
          throw e
        }
        const [asset] = await registry.ingest([file], signal)
        return { entries, file, asset }
      }
      const result =
        kind === 'mcp'
          ? await mcpTool(service, signal, list ? undefined : { name: name ?? '', arguments: params })
          : { output: await jsonTool(service, params, signal) }
      // Treat returned content as display data only. Never evaluate it or
      // dispatch further requests on behalf of a remote tool.
      const clean = (s: string) => (key ? s.replaceAll(key, '[密钥已隐藏]') : s)
      return {
        entries,
        output: result.output ? clean(result.output).slice(0, 120000) : undefined,
        tools:
          'tools' in result
            ? result.tools?.map((t) => ({
                name: clean(t.name),
                schema: clean(t.schema),
                description: clean(t.description),
              }))
            : undefined,
      }
    })
  })
}
