import { randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { open, lstat, readFile, rename, unlink } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { parseEnv } from 'node:util'
import type { ModelDraft, ModelSettings, ServiceName, ServiceDraft } from '../core/preferences'
import { endpoint, credential } from './intelligence'
import { seal, unseal, type Vault } from './vault'

type Values = Record<string, string | undefined>
type Defaults = { cli: string; model: string }
type Service = { url: string; model: string; key: string }
type Modes = Pick<ModelDraft, 'speech' | 'useLLM'>

const names = [
  'WHISPER_MODEL',
  'LLM_MODE',
  'LLM_URL',
  'LLM_MODEL',
  'LLM_KEY',
  'ASR_MODE',
  'ASR_URL',
  'ASR_MODEL',
  'ASR_KEY',
]
const options = [...names, 'FFMPEG', 'FFPROBE', 'WHISPER_BIN']
const prefix = 'CUTFLOW_'

export function configValues(env: Values) {
  const result: Values = {}
  for (const name of options) {
    const value = env[prefix + name]?.trim()
    if (value) result[name] = value
  }
  return result
}

export function destination(name: ServiceName, url: string) {
  if (!url || url.length > 2048 || /[\s?#\\]/.test(url)) throw Error('请填写不含空格、参数或片段的服务地址')
  return endpoint(name === 'llm' ? 'LLM' : 'ASR', url).href
}

function safeDisplay(raw: string) {
  if (!raw) return ''
  try {
    destination('asr', raw)
    return raw
  } catch {
    // Older, manually authored configurations can contain query tokens.
    return ''
  }
}

const invalid = () => Error('配置文件包含多行或特殊写法。请通过配置文件夹检查 cutflow.env 后重启')

function quote(value: string) {
  if (/[\x00-\x1f\x7f]/.test(value)) throw invalid()
  const q = ["'", '"', String.fromCharCode(96)].find((ch) => !value.includes(ch))
  if (!q) throw invalid()
  return value ? q + value + q : ''
}

// Preserve unrelated settings, comments and binary overrides. Refuse writes
// when the result would change the meaning of any unmanaged variable.
export function patchConfig(source: string, updates: Values) {
  const pending = new Set(Object.keys(updates))
  const rows: string[] = []
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  for (const line of source.split(/\r?\n/)) {
    const key = line.match(/^\s*(?:export\s+)?CUTFLOW_(\w+)\s*=/)?.[1]
    if (!key || !Object.hasOwn(updates, key)) {
      rows.push(line)
      continue
    }
    if (pending.delete(key)) rows.push(prefix + key + '=' + quote(updates[key] || ''))
  }
  while (rows.at(-1) === '') rows.pop()
  for (const key of pending) rows.push(prefix + key + '=' + quote(updates[key] || ''))
  const result = rows.join(eol) + eol
  const expected = parseEnv(source)
  for (const [key, value] of Object.entries(updates)) expected[prefix + key] = value || ''
  const parsed = parseEnv(result)
  if (
    Object.keys(parsed).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([key, value]) => parsed[key] !== value)
  )
    throw invalid()
  return result
}

export async function loadConfig(path: string) {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024) throw Error('无效配置')
    return await readFile(path, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw Error('无法安全读取 cutflow.env，请检查文件和权限')
  }
}

export async function writeConfig(path: string, previous: string, content: string) {
  const tmp = path + '.' + randomUUID()
  const file = await open(tmp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(content)
      await file.sync()
    } finally {
      await file.close()
    }
    if ((await loadConfig(path)) !== previous) throw Error('配置文件已被其他程序修改，请重启应用后重试')
    await rename(tmp, path)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

export async function validateModel(path: string) {
  const invalid = Error('请选择本机有效的 Whisper GGML 模型文件（.bin）')
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || !/\.bin$/i.test(path)) throw invalid
  const model = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined)
  if (!model) throw invalid
  try {
    const bytes = Buffer.alloc(4)
    const info = await model.stat()
    if (!info.isFile() || info.size < 1024 * 1024) throw invalid
    await model.read(bytes, 0, 4, 0)
    if (bytes.readUInt32LE(0) !== 0x67676d6c) throw invalid
  } finally {
    await model.close()
  }
}

export class ModelConfig {
  private revision: string = randomUUID()
  private selected?: string
  private saving = false
  private values: Values
  private readonly locked: Record<ServiceName, boolean>
  private modes: Modes
  private unreadable = new Set<string>()

  constructor(
    private path: string,
    private source: string,
    overrides: Values,
    private defaults: Defaults,
    private env: Values,
    private vault?: Vault,
  ) {
    const inherited = configValues(overrides)
    const file = parseEnv(source)
    const saved = configValues(file)
    for (const name of ['LLM', 'ASR']) {
      const token = file[prefix + name + '_SEALED']
      if (
        !vault ||
        !token ||
        saved[name + '_KEY'] ||
        inherited[name + '_KEY'] ||
        (inherited[name + '_URL'] && inherited[name + '_URL'] !== saved[name + '_URL'])
      )
        continue
      try {
        saved[name + '_KEY'] = unseal(vault, name + ' ' + saved[name + '_URL'], token)
      } catch {
        this.unreadable.add(name)
      }
    }
    this.values = { ...saved, ...inherited }
    const v = this.values
    // A launcher can override a server, but it cannot repurpose a key
    // saved for a different server.
    for (const name of ['ASR', 'LLM']) {
      const url = name + '_URL',
        key = name + '_KEY'
      if (inherited[url] && inherited[url] !== saved[url] && !inherited[key]) delete v[key]
    }
    this.locked = {
      llm: Object.keys(inherited).some((k) => k.startsWith('LLM_')),
      asr: Object.keys(inherited).some((k) => k.startsWith('ASR_') || k === 'WHISPER_MODEL'),
    }
    // Supplying only a key at launch should never reactivate a disabled service.
    const speechMode =
      inherited.ASR_MODE || (inherited.WHISPER_MODEL ? 'local' : inherited.ASR_URL ? 'remote' : v.ASR_MODE)
    const modelMode = inherited.LLM_MODE || (inherited.LLM_URL ? 'remote' : v.LLM_MODE)
    this.modes = {
      speech:
        speechMode === 'local' || speechMode === 'remote' || speechMode === 'off'
          ? speechMode
          : v.WHISPER_MODEL
            ? 'local'
            : v.ASR_URL
              ? 'remote'
              : defaults.model && (v.WHISPER_BIN || defaults.cli)
                ? 'local'
                : 'off',
      useLLM: modelMode !== 'off' && !!v.LLM_URL && !!v.LLM_MODEL,
    }
    this.apply()
  }
  private apply() {
    const values = { ...this.values }
    values.WHISPER_BIN ||= this.defaults.cli
    values.WHISPER_MODEL =
      this.modes.speech === 'local' ? values.WHISPER_MODEL || this.defaults.model : undefined
    if (this.modes.speech !== 'remote' || this.unreadable.has('ASR')) delete values.ASR_URL
    if (!this.modes.useLLM || this.unreadable.has('LLM')) delete values.LLM_URL
    for (const key of options) {
      const value = values[key]
      if (this.vault && this.env === process.env && key.endsWith('_KEY')) {
        credential(key, value)
        delete this.env[prefix + key]
        continue
      }
      if (value) this.env[prefix + key] = value
      else delete this.env[prefix + key]
    }
  }

  private saved(name: ServiceName): Service {
    const group = name.toUpperCase()
    return {
      url: this.values[group + '_URL'] || '',
      model: this.values[group + '_MODEL'] || (name === 'asr' ? 'whisper-1' : ''),
      key: this.values[group + '_KEY'] || '',
    }
  }

  view(): ModelSettings {
    const view = (s: ServiceName) => {
      const { url, model } = this.saved(s)
      return { url: safeDisplay(url), model }
    }
    const info = (s: ServiceName) => ({
      locked: this.locked[s],
      hasKey: !!this.saved(s).key || this.unreadable.has(s.toUpperCase()),
    })
    return {
      revision: this.revision,
      draft: {
        ...this.modes,
        asr: view('asr'),
        llm: view('llm'),
        localModel: this.values.WHISPER_MODEL || '',
      },
      asr: info('asr'),
      llm: info('llm'),
      bundled: !!this.defaults.model,
      plaintext:
        !!this.vault &&
        (['asr', 'llm'] as const).some(
          (name) => !this.locked[name] && !!parseEnv(this.source)[prefix + name.toUpperCase() + '_KEY'],
        ),
      unavailable: this.unreadable.size > 0,
    }
  }
  localPath() {
    return this.values.WHISPER_MODEL || this.defaults.model
  }
  async choose(path: string) {
    await validateModel(path)
    this.selected = path
    return path
  }

  private current(revision: string) {
    if (revision !== this.revision || this.saving) throw Error('配置已变化，请重新打开设置中心')
  }
  private service(name: ServiceName, choice: ServiceDraft, active: boolean): Service {
    const prev = this.saved(name)
    if (this.unreadable.has(name.toUpperCase()) && choice.key === undefined)
      throw Error('原密钥不可读，请重新填写或移除')
    const url = choice.url.trim()
    const model = choice.model.trim() || (name === 'asr' ? 'whisper-1' : '')
    if (this.locked[name] && (url !== prev.url || model !== prev.model || choice.key !== undefined))
      throw Error('该服务由启动环境管理')
    if (active || url) destination(name, url)
    if (active && !model) throw Error('请填写模型名称')
    if (model.length > 256 || /[\x00-\x1f\x7f]/.test(model)) throw Error('请检查模型名称')
    if (prev.key && choice.key === undefined && url !== prev.url)
      throw Error('服务地址已变化，请重新填写密钥或选择移除已存密钥')
    const key = choice.key === undefined ? prev.key : (choice.key || '').trim()
    if (key.length > 4096 || /[^\x21-\x7e]/.test(key)) throw Error('密钥包含无效字符')
    return { url, model, key }
  }

  connection(revision: string, name: ServiceName, choice: ServiceDraft) {
    this.current(revision)
    return this.service(name, choice, true)
  }

  async save(revision: string, draft: ModelDraft, migrate = false) {
    this.current(revision)
    this.saving = true
    try {
      const updates: Values = {}
      const modes = { ...this.modes }
      const previous = this.view().draft
      const changeSpeech = draft.speech !== previous.speech || draft.localModel !== previous.localModel
      const changeLLM = draft.useLLM !== previous.useLLM
      if (!this.locked.asr && changeSpeech) {
        const model = draft.localModel
        if (model && model !== this.selected && model !== this.values.WHISPER_MODEL)
          throw Error('请从文件选择窗口指定本地模型')
        if (draft.speech === 'local') {
          if (!this.values.WHISPER_BIN && !this.defaults.cli && !model)
            throw Error('未找到内置 Whisper，请先配置本地识别器')
          await validateModel(model || this.defaults.model)
        }
        modes.speech = draft.speech
        updates.WHISPER_MODEL = model
        updates.ASR_MODE = modes.speech
      }
      if (!this.locked.llm && changeLLM) {
        modes.useLLM = draft.useLLM
        updates.LLM_MODE = draft.useLLM ? 'remote' : 'off'
      }
      for (const name of ['asr', 'llm'] as const) {
        if (this.locked[name]) continue
        const enabled = name === 'asr' ? modes.speech === 'remote' : modes.useLLM
        const wasEnabled = name === 'asr' ? previous.speech === 'remote' : previous.useLLM
        const input = draft[name]
        // Untouched manual settings may have custom syntax (or a URL with
        // sensitive query parameters). Preserve them when editing another tab.
        if (
          input.url === previous[name].url &&
          input.model === previous[name].model &&
          input.key === undefined &&
          (!enabled || wasEnabled)
        )
          continue
        const { url, model, key } = this.service(name, input, enabled)
        updates[name.toUpperCase() + '_URL'] = url
        updates[name.toUpperCase() + '_MODEL'] = model
        updates[name.toUpperCase() + '_KEY'] = key
      }
      const disk = { ...updates }
      if (this.vault)
        for (const name of ['llm', 'asr'] as const) {
          if (this.locked[name]) continue
          const group = name.toUpperCase()
          const field = group + '_KEY'
          const key = updates[field] ?? this.values[field]
          if (updates[field] === undefined && !(migrate && key)) continue
          if (!migrate && key && draft[name].key === undefined && parseEnv(this.source)[prefix + field]) {
            delete disk[field]
            continue
          }
          const url = updates[group + '_URL'] ?? this.values[group + '_URL']
          disk[field] = ''
          disk[group + '_SEALED'] = key ? seal(this.vault, group + ' ' + url, key) : ''
        }
      const next = patchConfig(this.source, disk)
      await writeConfig(this.path, this.source, next)
      this.source = next
      for (const group of this.unreadable)
        if (updates[group + '_KEY'] !== undefined) this.unreadable.delete(group)
      Object.assign(this.values, updates)
      this.modes = modes
      this.revision = randomUUID()
      this.selected = undefined
      this.apply()
      return this.view()
    } finally {
      this.saving = false
    }
  }
}

export function bundledFiles(cli: string, model: string): Defaults {
  return { cli: existsSync(cli) ? cli : '', model: existsSync(model) ? model : '' }
}
