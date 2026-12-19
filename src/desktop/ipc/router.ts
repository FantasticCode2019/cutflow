import {
  events,
  keys,
  messages,
  requests,
  type MessageName,
  type RequestName,
  type Reply,
  type WireArgs,
  type Notify,
} from './channels'
import { checkReply, checkRequest, eventChecks, messageChecks, validArgs } from './validation'

type Frame = { url: string }
type Source = { senderFrame: Frame | null }
interface Main {
  handle(channel: string, listener: (event: Source, ...args: unknown[]) => Promise<unknown>): void
  on(channel: string, listener: (event: Source, ...args: unknown[]) => void): void
}

type Handler = (...args: unknown[]) => unknown
type Name = MessageName | RequestName

export class IpcRouter {
  private handlers = new Map<Name, Handler>()
  private connected = false
  private closing = false
  private readonly pending = new Set<Promise<unknown>>()

  private add(name: Name, handler: Handler) {
    if (this.connected || this.handlers.has(name)) throw Error('重复注册 IPC · ' + name)
    this.handlers.set(name, handler)
  }

  handle = <K extends RequestName>(
    name: K,
    handler: (...args: WireArgs<K>) => Reply<K> | Promise<Reply<K>>,
  ) => this.add(name, handler as Handler)
  on = <K extends MessageName>(name: K, handler: (...args: WireArgs<K>) => void) =>
    this.add(name, handler as Handler)

  connect(main: Main, page: string, currentFrame: () => Frame | undefined) {
    if (this.connected) throw Error('重复绑定 IPC')
    // Fail before installing a partial bridge.
    const names = [...Object.values(requests), ...Object.values(messages), ...Object.values(events)]
    if (new Set(names).size !== names.length) throw Error('IPC 通道名冲突')
    for (const name of [...keys(requests), ...keys(messages)])
      if (!this.handlers.has(name)) throw Error('缺少 IPC 处理器 · ' + name)
    const trusted = ({ senderFrame }: Source) =>
      !this.closing && senderFrame != null && senderFrame === currentFrame() && senderFrame.url === page
    for (const name of keys(requests)) {
      const handler = this.handlers.get(name)!
      main.handle(requests[name], async (event, ...args) => {
        if (!trusted(event)) throw Error('无效的请求来源')
        checkRequest(name, args)
        const request = Promise.resolve(handler(...args))
        this.pending.add(request)
        try {
          const result = await request
          checkReply(name, result)
          return result
        } finally {
          this.pending.delete(request)
        }
      })
    }
    for (const name of keys(messages)) {
      const handler = this.handlers.get(name)!
      main.on(messages[name], (event, ...args) => {
        // Fire-and-forget calls have no rejection channel.
        if (trusted(event) && validArgs(args, messageChecks[name])) handler(...args)
      })
    }
    this.connected = true
  }

  async shutdown() {
    this.closing = true
    await Promise.allSettled(this.pending)
  }
}

export function notifications(send: Notify): Notify {
  return (channel, value) => {
    if (eventChecks[channel](value)) send(channel, value)
  }
}
