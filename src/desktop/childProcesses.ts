import { execFile, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const active = new Map<Promise<number | null>, AbortController>()

// ChildProcess 'error' and 'exit' can precede the closure of stdio. Keep
// tracking the child until 'close' so Windows can release temporary files.
export function waitForClose(child: ChildProcess, signal?: AbortSignal) {
  const shutdown = new AbortController()
  const stop = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal
  const closed = new Promise<number | null>((resolve, reject) => {
    let failure: Error | undefined
    const kill = () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    child.on('error', (error) => {
      failure ??= error
    })
    child.once('close', (code) => {
      active.delete(closed)
      stop.removeEventListener('abort', kill)
      if (stop.aborted) reject(stop.reason)
      else if (failure) reject(failure)
      else resolve(code)
    })
    if (stop.aborted) kill()
    else stop.addEventListener('abort', kill, { once: true })
  })
  active.set(closed, shutdown)
  return closed
}

// Keep execFile's bounded output for short commands. Passing the signal to
// execFile directly can reject its promise while the process is still alive.
export async function capture(
  command: string,
  args: string[],
  { signal, ...limits }: { signal: AbortSignal; timeout: number; maxBuffer?: number },
) {
  signal.throwIfAborted()
  const output = execute(command, args, {
    ...limits,
    encoding: 'buffer',
    windowsHide: true,
    killSignal: 'SIGKILL',
  })
  const closed = waitForClose(output.child, signal)
  return output.finally(() => closed)
}

// A hardware capability probe may have already returned via Promise.race.
// Its output is disposable, but the process still belongs to this application.
export async function shutdownChildren() {
  for (const shutdown of active.values()) shutdown.abort()
  await Promise.allSettled(active.keys())
}
