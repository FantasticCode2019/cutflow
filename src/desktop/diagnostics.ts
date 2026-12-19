import { totalmem, platform, arch, release } from 'node:os'
import { statfs } from 'node:fs/promises'
import { basename } from 'node:path'
import type { LocalCheck, ServiceName } from '../core/preferences'
import { binary } from './media/runtime'
import { capture } from './childProcesses'
import { validateModel, destination } from './modelSettings'
import { env, postTo } from './intelligence'

function silence() {
  const buffer = new ArrayBuffer(44 + 32000)
  const data = new DataView(buffer)
  const text = (offset: number, value: string) =>
    new Uint8Array(buffer, offset, value.length).set(Buffer.from(value, 'ascii'))
  text(0, 'RIFF')
  data.setUint32(4, buffer.byteLength - 8, true)
  text(8, 'WAVEfmt ')
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, 1, true)
  data.setUint32(24, 16000, true)
  data.setUint32(28, 32000, true)
  data.setUint16(32, 2, true)
  data.setUint16(34, 16, true)
  text(36, 'data')
  data.setUint32(40, buffer.byteLength - 44, true)
  return new Blob([buffer], { type: 'audio/wav' })
}

// Exercise the same protocol as editing, without reading a project or a recording.
export async function checkConnection(
  service: ServiceName,
  config: { model: string; url: string; key: string },
  signal: AbortSignal,
) {
  const url = new URL(destination(service, config.url))
  if (service === 'llm') {
    const body = JSON.stringify({
      model: config.model,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: 'Respond only with a JSON object containing ok set to true.' }],
    })
    const answer = await postTo('LLM', url, config.key, body, signal, 15000)
    const content = answer?.choices?.[0]?.message?.content
    try {
      if (typeof content !== 'string' || JSON.parse(content)?.ok !== true) throw Error()
    } catch {
      throw Error('服务已响应，模型未返回预期的 JSON 对象')
    }
    return '连接成功，模型支持 JSON 回复。'
  }
  const form = new FormData()
  form.set('model', config.model)
  form.set('response_format', 'verbose_json')
  form.set('timestamp_granularities[]', 'segment')
  form.set('file', silence(), 'silence.wav')
  const answer = await postTo('ASR', url, config.key, form, signal, 15000)
  if (!Array.isArray(answer?.segments)) throw Error('服务已响应，但未返回视频转录所需的分段时间戳')
  return '连接成功，服务支持分段转录。'
}

export async function inspectRuntime(
  root: string,
  model: string,
  signal: AbortSignal,
): Promise<LocalCheck[]> {
  const run = async (name: string, args: string[]) => {
    const { stdout, stderr } = await capture(name, args, { signal, timeout: 6000, maxBuffer: 1024 * 1024 })
    return stdout + '\n' + stderr
  }
  const probe = async (label: string, check: () => Promise<string>, failure: string): Promise<LocalCheck> => {
    try {
      return { label, ok: true, detail: await check() }
    } catch {
      signal.throwIfAborted()
      return { label, ok: false, detail: failure }
    }
  }
  const rows = await Promise.all([
    probe(
      '可用磁盘空间',
      async () => {
        const disk = await statfs(root)
        return ((disk.bavail * disk.bsize) / 1024 ** 3).toFixed(1) + ' GiB · 应用数据所在磁盘'
      },
      '无法读取磁盘状态',
    ),
    ...(['ffmpeg', 'ffprobe'] as const).map((name) =>
      probe(
        name === 'ffmpeg' ? 'FFmpeg' : 'FFprobe',
        async () => {
          const text = await run(binary(name), ['-version'])
          const version = text.match(/\bversion\s+(\S+)/)?.[1]
          if (!version) throw Error()
          return version
        },
        '程序不可用，请检查安装包或配置路径',
      ),
    ),
    probe(
      '视频滤镜',
      async () => {
        const result = await run(binary('ffmpeg'), ['-hide_banner', '-filters'])
        const filters = ['cropdetect', 'v360', 'yadif', 'xfade', 'loudnorm', 'overlay']
        if (!filters.every((f) => new RegExp('\\s' + f + '\\s').test(result))) throw Error()
        return filters.join(' · ')
      },
      '缺少所需滤镜，部分画面工具可能不可用',
    ),
    probe(
      '视频编码',
      async () => {
        const encoders = await run(binary('ffmpeg'), ['-hide_banner', '-encoders'])
        const present = ['libx264', 'libx265', 'h264_videotoolbox', 'hevc_videotoolbox'].filter((e) =>
          encoders.includes(e),
        )
        if (!present.includes('libx264')) throw Error()
        return present.join(' · ') + '（已列出）'
      },
      '未检测到 libx264 编码器',
    ),
    probe(
      'Whisper CLI',
      async () => {
        const cli = env('WHISPER_BIN') || 'whisper-cli'
        if (!/whisper/i.test(await run(cli, ['--help']))) throw Error()
        return basename(cli)
      },
      '未找到本地语音识别程序',
    ),
    probe(
      '本地模型',
      async () => {
        await validateModel(model)
        return basename(model) + ' · GGML 文件头可读'
      },
      '请选择可读的 GGML 模型文件',
    ),
  ])
  return [
    {
      label: '系统',
      ok: true,
      detail: [
        platform() === 'darwin' ? 'macOS · Darwin' : 'Windows',
        release(),
        arch(),
        Math.round(totalmem() / 1024 ** 3) + ' GiB 内存',
      ].join(' · '),
    },
    ...rows,
  ]
}
