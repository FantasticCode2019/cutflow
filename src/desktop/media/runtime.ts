import { spawn } from 'node:child_process'
import { constants, setPriority } from 'node:os'
import { resolve } from 'node:path'
import { resolveMediaBinary } from '../binaries'
import { stillOptions } from '../stills'

export const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64'
type Tool = 'ffmpeg' | 'ffprobe'

export function binary(name: Tool): string {
  const runtime = process as NodeJS.Process & { resourcesPath?: string; defaultApp?: boolean }
  const root = runtime.resourcesPath && !runtime.defaultApp ? runtime.resourcesPath : process.cwd()
  return resolveMediaBinary(name, root)
}

interface IO {
  cwd?: string
  background?: boolean
  signal?: AbortSignal
  stdin?: Buffer
  data?: (chunk: Buffer) => void
  log?: (line: string) => void
}

export function lines(receive: (line: string) => void) {
  let tail = ''
  return (data: Buffer) => {
    const parts = (tail + data.toString('utf8')).split(/\r?\n/)
    tail = parts.pop()!.slice(-4096)
    parts.forEach(receive)
  }
}

// Never use a shell or accept command lines from the renderer. Drain both pipes
// while encoding and wait for close before cleaning up files (including on Windows).
export async function run(tool: Tool, args: string[], io: IO = {}): Promise<Buffer> {
  const { signal, data, log } = io
  signal?.throwIfAborted()
  const common = ['-hide_banner', '-loglevel', log ? 'info' : 'error']
  if (tool === 'ffmpeg') common.push('-nostdin', '-nostats')
  return new Promise((accept, reject) => {
    const child = spawn(binary(tool), [...common, ...args], { windowsHide: true, cwd: io.cwd })
    if (io.background && child.pid) {
      // Give interactive playback priority over the queue on busy machines.
      try {
        setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
        // Some managed hosts disallow priority changes. Encoding can continue.
      }
    }
    child.stdin.on('error', () => {
      /* FFmpeg can close its input early on failure or cancellation. */
    })
    child.stdin.end(io.stdin)
    const stop = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', stop, { once: true })
    let err = ''
    const out: Buffer[] = []
    child.stdout.on('data', data ?? ((chunk: Buffer) => out.push(chunk)))
    child.stderr.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-2048)
    })
    if (log) child.stderr.on('data', lines(log))
    child.once('error', (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', stop)
      reject(
        error.code === 'ENOENT'
          ? new Error(`找不到 ${tool}，请安装 FFmpeg 或指定 CUTFLOW_${tool.toUpperCase()}`)
          : error,
      )
    })
    child.once('close', (code) => {
      signal?.removeEventListener('abort', stop)
      if (signal?.aborted) reject(signal.reason)
      else if (code !== 0) reject(new Error(`${tool} 处理失败（${code}）\n${err.trim()}`))
      else accept(Buffer.concat(out))
    })
  })
}

export const input = (path: string, rate?: string) => [
  ...stillOptions(path, rate),
  '-protocol_whitelist',
  'file',
  '-i',
  resolve(path),
]
