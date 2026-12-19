import type { Bridge } from '../../core/bridge'
import { events, keys, messages, requests } from './channels'

type Listener = (event: unknown, value: unknown) => void
interface Renderer {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  send(channel: string, ...args: unknown[]): void
  on(channel: string, listener: Listener): void
  off(channel: string, listener: Listener): void
}

export function createClient(ipc: Renderer, pathFor: (file: File) => string, appleSilicon: boolean): Bridge {
  // Derive the exposed functions only from the allowlist. No raw channel,
  // WebContents, event object or path resolver is exposed to the page.
  const api: Record<string, unknown> = { appleSilicon }
  for (const name of keys(requests)) {
    const channel = requests[name]
    api[name] =
      name === 'drop'
        ? (files: File[], count: number) =>
            ipc.invoke(
              channel,
              files.map((file) => pathFor(file)),
              count,
            )
        : (...args: unknown[]) => ipc.invoke(channel, ...args)
  }
  for (const name of keys(messages)) api[name] = (...args: unknown[]) => ipc.send(messages[name], ...args)
  for (const name of keys(events)) {
    const channel = events[name]
    api[name] = (callback: (value: unknown) => void) => {
      const receive: Listener = (_, value) => callback(value)
      ipc.on(channel, receive)
      return () => {
        ipc.off(channel, receive)
      }
    }
  }
  return api as unknown as Bridge
}
