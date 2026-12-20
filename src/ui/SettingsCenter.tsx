import { useEffect, useState } from 'react'
import {
  Bot,
  Plug,
  CheckCircle2,
  CircleAlert,
  FolderOpen,
  HardDrive,
  Loader,
  Mic,
  Monitor,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import type { Capability } from '../core/bridge'
import type {
  CacheType,
  CacheUsage,
  LocalCheck,
  ModelDraft,
  ModelSettings,
  ServiceDraft,
  ServiceName,
} from '../core/preferences'
import { Modal } from './common'
import { Connections } from './Connections'
import type { Asset } from '../core/types'
import './settingsCenter.css'

const sections = {
  asr: { title: '语音识别', icon: Mic },
  llm: { title: '剪辑模型', icon: Bot },
  connections: { title: 'API 与 MCP', icon: Plug },
  runtime: { title: '环境检测', icon: Monitor },
  cache: { title: '缓存管理', icon: HardDrive },
}
type Section = keyof typeof sections
const cacheLabels = {
  proxies: '媒体代理与缩略图',
  proofs: '合成预览',
  analysis: '转录与静音分析',
  segments: '导出分段',
}
const cacheHints = {
  proxies: '代理视频、缩略图和音频波形',
  segments: '已渲染的视频段和完整混音。清理后需重新渲染，不影响已导出的成片',
  proofs: '分段画面和已合成的预览视频',
  analysis: '本机转录文本、静音区间和镜头索引，最多保留 7 天',
}

export function fileSize(n: number) {
  const exp = n < 1024 ? 0 : n < 1024 ** 2 ? 1 : n < 1024 ** 3 ? 2 : 3
  return (n / 1024 ** exp).toFixed(exp ? 1 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][exp]
}

type RemoteProps = {
  name: ServiceName
  value: ServiceDraft
  patch: (update: ServiceDraft) => void
  saved: ModelSettings
  test: () => void
}
function RemoteService({ name, value, patch, saved, test }: RemoteProps) {
  const speech = name === 'asr'
  const { locked, hasKey } = saved[name]
  const unused = hasKey && value.key === undefined
  return (
    <>
      <fieldset disabled={locked}>
        <label>
          服务地址
          <input
            type="url"
            value={value.url}
            spellCheck={false}
            placeholder="https://example.com/v1"
            maxLength={2048}
            onChange={(e) => patch({ ...value, url: e.target.value })}
          />
        </label>
        <label>
          模型名称
          <input
            value={value.model}
            spellCheck={false}
            placeholder={speech ? 'whisper-1' : '输入服务提供的模型标识'}
            maxLength={256}
            onChange={(e) => patch({ ...value, model: e.target.value })}
          />
        </label>
        <label>
          访问密钥（可选）
          <input
            type="password"
            autoComplete="new-password"
            placeholder={
              unused
                ? '已保存 · 留空保留原密钥'
                : value.key === null
                  ? '保存后移除原密钥'
                  : '不需要密钥时留空'
            }
            spellCheck={false}
            value={value.key ?? ''}
            maxLength={4096}
            onChange={(e) => patch({ ...value, key: e.target.value || undefined })}
          />
        </label>
        {hasKey && (
          <button
            className="pref-link"
            onClick={() => patch({ ...value, key: value.key === null ? undefined : null })}
          >
            {value.key === null ? '保留已存密钥' : '移除已存密钥'}
          </button>
        )}
        {unused && saved.draft[name].url !== value.url.trim() && (
          <p className="pref-warning">地址已变更，请填写新密钥或移除原密钥。</p>
        )}
      </fieldset>
      <p>
        {speech ? '测试只发送 1 秒合成静音，检查分段转录。' : '测试只发送固定指令，要求模型返回 JSON。'}
        请求会使用上方服务和密钥，可能产生费用。
      </p>
      <button className="secondary" onClick={test}>
        测试连接
      </button>
    </>
  )
}

type Props = {
  add: (asset: Asset) => boolean
  close: () => void
  changed: (caps: Capability) => void
  cleared: () => void
}
export function SettingsCenter({ add, close, changed, cleared }: Props) {
  const [draftConnection, dirtyConnection] = useState(false)
  const [tab, select] = useState<Section>('asr')
  const [saved, loaded] = useState<ModelSettings>()
  const [draft, edit] = useState<ModelDraft>()
  const [checks, inspect] = useState<LocalCheck[]>()
  const [usage, scan] = useState<CacheUsage[]>()
  const [busy, setBusy] = useState('')
  const [result, report] = useState<{ message: string; error?: boolean }>()
  const api = window.cutflow
  const dirty = !!draft && JSON.stringify(saved?.draft) !== JSON.stringify(draft)
  const locked = tab === 'asr' || tab === 'llm' ? saved?.[tab].locked : false
  function apply(value: ModelSettings) {
    loaded(value)
    edit(value.draft)
  }
  async function perform(title: string, task: () => Promise<void>) {
    if (busy) return
    setBusy(title)
    report(undefined)
    try {
      await task()
    } catch (e) {
      const message = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      report({ error: true, message: message.includes('AbortError') ? '已取消请求。' : message })
    } finally {
      setBusy('')
    }
  }
  function refresh(next: Section) {
    if (next === tab && next === 'connections') return
    if (draftConnection && !window.confirm('放弃未保存的连接修改？')) return
    dirtyConnection(false)
    select(next)
    report(undefined)
    if (next === 'runtime') void perform('正在检查本机环境', async () => inspect(await api.inspectRuntime()))
    if (next === 'cache') void perform('正在统计缓存', async () => scan(await api.cacheUsage()))
  }
  useEffect(() => {
    void perform('正在读取配置', async () => apply(await api.modelSettings()))
  }, [])

  function leave() {
    if (!busy && (!(dirty || draftConnection) || window.confirm('有尚未保存的设置，放弃更改并关闭？')))
      close()
  }
  function patch(update: Partial<ModelDraft>) {
    if (draft) edit({ ...draft, ...update })
    report(undefined)
  }
  function save(migrate = false) {
    if (!draft || !saved) return
    void perform('正在保存', async () => {
      apply(await api.saveModels(saved.revision, draft, migrate))
      changed(await api.capabilities())
      report({ message: '设置已保存，新任务即刻生效。' })
    })
  }
  function pick() {
    void perform('正在选择本地模型', async () => {
      const localModel = await api.chooseWhisper()
      if (localModel) patch({ localModel })
    })
  }
  function remove(row: CacheUsage) {
    if (!window.confirm('清理本机所有工程的「' + cacheLabels[row.kind] + '」缓存？正在使用的文件将保留。'))
      return
    void perform('正在清理缓存', async () => {
      const updated = await api.cleanCache(row.kind)
      scan(updated)
      if (row.kind === 'analysis') cleared()
      const after = updated.find((x) => x.kind === row.kind)!
      const delta = Math.max(0, row.bytes - after.bytes)
      report({
        message:
          '已释放 ' +
          fileSize(delta) +
          '。' +
          (after.bytes > after.retained ? '部分文件暂时无法清理，请稍后重试。' : ''),
      })
    })
  }
  const remote = (name: ServiceName) =>
    saved &&
    draft && (
      <RemoteService
        name={name}
        saved={saved}
        value={draft[name]}
        patch={(service) => patch({ [name]: service })}
        test={() =>
          void perform('正在测试连接', async () =>
            report({ message: await api.testService(saved.revision, name, draft[name]) }),
          )
        }
      />
    )
  const cancellable = ['正在测试连接', '正在检查本机环境', '正在调用服务', '正在生成工具参数'].includes(busy)
  return (
    <Modal title="设置中心" close={leave}>
      <div className="prefs">
        <nav aria-label="设置分类">
          {(Object.keys(sections) as Section[]).map((key) => {
            const { icon: Icon, title } = sections[key]
            return (
              <button key={key} disabled={!!busy} aria-pressed={tab === key} onClick={() => refresh(key)}>
                <Icon />
                {title}
              </button>
            )
          })}
        </nav>
        <div className="pref-pane" key={tab}>
          <div className="pref-line">
            <h3>{sections[tab].title}</h3>
            {(tab === 'cache' || tab === 'runtime') && (
              <button disabled={!!busy} onClick={() => refresh(tab)}>
                <RefreshCw />
                重新检测
              </button>
            )}
          </div>
          <fieldset disabled={!!busy}>
            {locked && (
              <p className="pref-warning">此配置由系统环境变量或开发环境的 .env 管理。修改后请重启应用。</p>
            )}
            {tab === 'connections' && <Connections add={add} perform={perform} dirty={dirtyConnection} />}
            {tab === 'asr' && draft && saved && (
              <>
                <label>
                  识别方式
                  <select
                    disabled={locked}
                    value={draft.speech}
                    onChange={(e) => patch({ speech: e.target.value as ModelDraft['speech'] })}
                  >
                    <option value="local">本地 Whisper</option>
                    <option value="remote">语音服务</option>
                    <option value="off">关闭语音识别</option>
                  </select>
                </label>
                {draft.speech === 'local' && (
                  <>
                    <p>录音和原声在本机处理。识别失败时不会改用远程服务。原声译英需要多语言模型。</p>
                    <div className="pref-box">
                      <span>Whisper 模型</span>
                      <p className="pref-model">
                        {draft.localModel ||
                          (saved.bundled ? '内置多语言模型 · ggml-base.bin' : '未找到内置模型')}
                      </p>
                      {!locked && (
                        <div className="pref-line">
                          <button className="secondary" onClick={pick}>
                            <FolderOpen />
                            选择本地模型
                          </button>
                          {draft.localModel && saved.bundled && (
                            <button onClick={() => patch({ localModel: '' })}>恢复内置模型</button>
                          )}
                        </div>
                      )}
                    </div>
                    <p>本地模型需使用 GGML 格式的 .bin 文件。可在「环境检测」核对识别程序和已保存模型。</p>
                  </>
                )}
                {draft.speech === 'remote' && (
                  <>
                    <p>
                      松开麦克风会发送录音。视频转录另需确认，默认仅成片。选择原片整轨会发送已剪掉的部分。支持
                      HTTPS 或本机 HTTP。
                    </p>
                    {remote('asr')}
                  </>
                )}
                {draft.speech === 'off' && <p>暂停语音输入和自动转录。保留本机配置与工程中的逐字稿。</p>}
              </>
            )}
            {tab === 'llm' && draft && (
              <>
                <label>
                  模型服务
                  <select
                    disabled={locked}
                    value={draft.useLLM ? 'on' : 'off'}
                    onChange={(e) => patch({ useLLM: e.target.value === 'on' })}
                  >
                    <option value="off">关闭 · 使用本地指令</option>
                    <option value="on">启用 · 兼容 Chat Completions</option>
                  </select>
                </label>
                <p>
                  {draft.useLLM
                    ? '启用后助手默认使用此模型。智能规划、字幕翻译、图像理解和创作共用此地址。镜头理解需支持图片输入。'
                    : '关闭后仍可使用本地剪辑指令。模型服务可用于剪辑规划与字幕翻译，关闭会保留已存配置。'}
                </p>
                {draft.useLLM && remote('llm')}
              </>
            )}
            {(tab === 'asr' || tab === 'llm') && (
              <>
                <p className="pref-note">
                  新密钥由系统加密后保存在本机。Mac 使用钥匙串保护加密密钥。保存时不会联网。
                </p>
                {saved?.plaintext && (
                  <p className="pref-warning">
                    检测到旧版明文密钥。
                    <button className="pref-link" disabled={dirty} onClick={() => save(true)}>
                      迁移至系统加密存储
                    </button>
                  </p>
                )}
                {saved?.unavailable && (
                  <p className="pref-warning">有密钥不可读，请解锁钥匙串后重启，或重新填写密钥。</p>
                )}
              </>
            )}
            {tab === 'runtime' && (
              <>
                <p>只检查本机的媒体工具、模型和磁盘，不会连接任何模型服务。</p>
                {checks?.map((row) => (
                  <div className="pref-row" key={row.label}>
                    {row.ok ? <CheckCircle2 className="pref-ok" /> : <CircleAlert className="pref-bad" />}
                    <span>{row.label}</span>
                    <small>{row.detail}</small>
                  </div>
                ))}
                <p>编码器列表仅反映本机 FFmpeg 构建。实际可用性在导出时检测。</p>
              </>
            )}
            {tab === 'cache' && usage && (
              <>
                <p>
                  合计 {fileSize(usage.reduce((n, item) => n + item.bytes, 0))}
                  。仅统计可识别的缓存。清理不影响原片、工程、模型或导出的文件。
                </p>
                {usage.map((row) => (
                  <div className="pref-box" key={row.kind}>
                    <div className="pref-line">
                      <b>{cacheLabels[row.kind]}</b>
                      <span>{fileSize(row.bytes)}</span>
                    </div>
                    <p>{cacheHints[row.kind]}</p>
                    <div className="pref-line">
                      <small>
                        {row.busy
                          ? '当前任务正在使用缓存'
                          : row.files + ' 个文件 · 保留使用中 ' + fileSize(row.retained)}
                      </small>
                      <button
                        className="secondary"
                        disabled={row.busy || row.retained >= row.bytes}
                        aria-label={'清理' + cacheLabels[row.kind]}
                        onClick={() => remove(row)}
                      >
                        <Trash2 />
                        清理
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}
          </fieldset>
        </div>
      </div>
      <footer className="pref-footer">
        <div role="status" className={result?.error ? 'pref-bad' : ''}>
          {busy ? (
            <>
              <Loader className="spin" />
              {busy}…
            </>
          ) : (
            result?.message || (dirty ? '设置尚未保存' : '')
          )}
        </div>
        {cancellable ? (
          <button
            className="secondary"
            onClick={() =>
              api.cancel(
                busy === '正在调用服务'
                  ? 'connector'
                  : busy === '正在生成工具参数'
                    ? 'intelligence'
                    : 'diagnostics',
              )
            }
          >
            {busy.includes('检测') || busy.includes('测试') ? '取消检测' : '取消请求'}
          </button>
        ) : (
          <>
            <button className="secondary" disabled={!!busy} onClick={leave}>
              关闭
            </button>
            <button className="primary" disabled={!!busy || !dirty} onClick={() => save()}>
              保存设置
            </button>
          </>
        )}
      </footer>
    </Modal>
  )
}
