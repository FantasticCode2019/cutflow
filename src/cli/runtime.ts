import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { resolveMediaBinary } from '../desktop/binaries'
import { capabilities, credential, env } from '../desktop/intelligence'
import { run } from '../desktop/media/runtime'
import { jsonTool, mcpTool, speechFile, parseArguments } from '../desktop/externalTools'
import { serviceURL } from '../desktop/connections'
import type { ConnectionKind } from '../core/connections'
import { CliError, invalid, readText, text, type Outputs, fileName } from './io'

// Resolve tools against our installation, never a caller's working directory.
export async function configure(file: string | undefined, signal: AbortSignal) {
  const script = realpathSync(process.argv[1])
  const root = resolve(dirname(script), script.endsWith('.ts') ? '../..' : '..')
  const bin = join(root, 'bin', process.platform + '-' + process.arch)
  if (file) {
    if (file === '-') invalid('请指定单独的本地配置文件')
    const config = parseEnv(await readText(file, signal, 1024 ** 2))
    const services = ['LLM', 'ASR', 'TTS', 'JSON', 'MCP']
    for (const service of services) {
      const name = 'CUTFLOW_' + service + '_'
      if (config[name + 'SEALED']) invalid('命令行不能直接读取桌面端密文，请使用独立配置或环境变量')
      // A URL override cannot silently re-use a token from a different source.
      if (
        config[name + 'KEY'] &&
        process.env[name + 'URL'] &&
        process.env[name + 'URL'] !== config[name + 'URL']
      )
        delete config[name + 'KEY']
      if (config[name + 'URL'] && !process.env[name + 'URL'] && process.env[name + 'KEY'])
        invalid('请在同一来源配置服务地址和密钥')
    }
    for (const [key, value] of Object.entries(config)) {
      if (
        value &&
        /^CUTFLOW_((LLM|ASR|TTS|MCP|JSON)_(URL|KEY|MODE|MODEL|VOICE)|WHISPER_MODEL)$/.test(key) &&
        !process.env[key]
      )
        process.env[key] = value
    }
  }
  for (const service of ['LLM', 'ASR', 'TTS', 'JSON', 'MCP']) {
    const key = service + '_KEY'
    const value = process.env['CUTFLOW_' + key]?.trim()
    if (value && (value.length > 4096 || /[^\x21-\x7e]/.test(value)))
      invalid('请检查 CUTFLOW_' + key + ' 的长度与字符')
    credential(key, value)
    delete process.env['CUTFLOW_' + key]
  }
  for (const tool of ['ffmpeg', 'ffprobe'] as const) {
    process.env['CUTFLOW_' + tool.toUpperCase()] = resolveMediaBinary(tool, root)
  }
  const cli = join(bin, process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli')
  if (existsSync(cli) && !env('WHISPER_BIN')) process.env.CUTFLOW_WHISPER_BIN = cli
  const local = join(root, 'bin', 'models', 'ggml-base.bin')
  const mode = env('ASR_MODE')
  if (mode && !['off', 'remote', 'local'].includes(mode))
    invalid('CUTFLOW_ASR_MODE 需为 off、remote 或 local')
  if (mode === 'remote' || mode === 'off') delete process.env.CUTFLOW_WHISPER_MODEL
  if (mode === 'local' || mode === 'off') delete process.env.CUTFLOW_ASR_URL
  if (
    mode !== 'off' &&
    mode !== 'remote' &&
    !env('WHISPER_MODEL') &&
    !env('ASR_URL') &&
    existsSync(local) &&
    existsSync(cli)
  )
    process.env.CUTFLOW_WHISPER_MODEL = local
  if (env('LLM_MODE') === 'off') delete process.env.CUTFLOW_LLM_URL
}
export async function doctor(signal: AbortSignal) {
  const media: Record<string, string> = {}
  for (const tool of ['ffmpeg', 'ffprobe'] as const)
    media[tool] = (await run(tool, ['-version'], { signal })).toString().split('\n')[0]
  return {
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    ...media,
    ...capabilities(),
    services: ['JSON', 'MCP', 'TTS'].filter((s) => env(s + '_URL')),
  }
}
export function service(kind: ConnectionKind, allowed: boolean) {
  if (!allowed)
    throw new CliError('REMOTE_DENIED', '外部调用可能发送数据或计费，请明确添加 --allow-remote', 4)
  const name = kind.toUpperCase()
  const url = serviceURL(kind, text(env(name + '_URL'), 'CUTFLOW_' + name + '_URL'))
  return {
    id: kind,
    kind,
    title: name,
    url,
    key: env(name + '_KEY') || '',
    model: env(name + '_MODEL') ?? '',
    voice: env(name + '_VOICE') ?? '',
  }
}
export async function remote(
  kind: ConnectionKind,
  allowed: boolean,
  input: string,
  signal: AbortSignal,
  tool?: string,
) {
  const s = service(kind, allowed)
  const response =
    kind === 'json'
      ? { output: await jsonTool(s, parseArguments(input), signal) }
      : await mcpTool(s, signal, tool ? { name: tool, arguments: parseArguments(input) } : undefined)
  const raw = 'tools' in response ? response.tools : JSON.parse(response.output!)
  return s.key
    ? JSON.parse(
        JSON.stringify(raw, (name, value) => {
          if (name.includes(s.key)) throw Error('服务返回了包含凭据的字段名，已拒绝显示结果')
          return typeof value === 'string' ? value.replaceAll(s.key, '[已隐藏]') : value
        }),
      )
    : raw
}
export async function speak(
  input: string,
  path: string,
  allowed: boolean,
  signal: AbortSignal,
  outputs: Outputs,
  voice?: string,
) {
  const s = service('tts', allowed)
  s.voice = text(voice ?? s.voice, '--voice 或 CUTFLOW_TTS_VOICE')
  text(s.model, 'CUTFLOW_TTS_MODEL')
  const file = fileName(path, '.mp3')
  const target = await outputs.stage(file)
  const bytes = await speechFile(s, input, signal)
  const { writeFile } = await import('node:fs/promises')
  await writeFile(target, bytes, { flag: 'wx', mode: 0o600, signal })
  return { file, bytes: bytes.length }
}
