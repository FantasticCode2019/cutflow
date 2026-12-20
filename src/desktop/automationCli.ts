import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { maxFileBytes } from './projectWrites'

// This worker has neither the desktop's service credentials nor permission
// to contact models. The manifest is sent as data, never shell arguments.
export function automationCli(
  script: string,
  args: string[],
  manifest?: unknown,
  signal?: AbortSignal,
  progress?: (fraction: number) => void,
) {
  signal?.throwIfAborted()
  const data = manifest === undefined ? '' : JSON.stringify(manifest)
  if (Buffer.byteLength(data) > maxFileBytes) throw Error('展开后的工作流超过 16 MB，请减少素材或步骤')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^CUTFLOW_(ASR|LLM|MCP|JSON|TTS|JOB)_/.test(k)),
  )
  return new Promise<unknown>((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [script, ...args, '--json', ...(progress ? ['--progress'] : [])],
      {
        env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        encoding: 'utf8',
        signal,
        timeout: progress ? 15 * 60_000 : 60_000,
        maxBuffer: 3 * maxFileBytes,
      },
      (error, stdout) => {
        if (signal?.aborted) return reject(signal.reason)
        try {
          const reply = JSON.parse(stdout)
          if (!error && reply.ok === true) return resolve(reply.result)
          if (typeof reply.error?.message === 'string') return reject(Error(reply.error.message))
        } catch {}
        reject(Error('本地工作流未返回结果，请在命令行任务中核对状态'))
      },
    )
    if (progress && child.stderr) {
      createInterface({ input: child.stderr }).on('line', (line) => {
        try {
          const { progress: next } = JSON.parse(line)
          if (typeof next === 'number' && next >= 0 && next <= 1) progress(next)
        } catch {
          /* Non-JSON runtime diagnostics are not progress. */
        }
      })
    }
    // On early failure the CLI can close stdin before the last buffer is sent.
    child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') reject(error)
    })
    child.stdin?.end(data)
  })
}
