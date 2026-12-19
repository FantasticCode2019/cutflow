export type ConnectionKind = 'tts' | 'json' | 'mcp'
export type Connection = {
  id: string
  title: string
  kind: ConnectionKind
  url: string
  model: string
  voice: string
  hasKey: boolean
}
export type ConnectionDraft = Omit<Connection, 'hasKey'> & { key?: string | null }
export type ConnectionCommand =
  | { action: 'list' }
  | { action: 'save'; value: ConnectionDraft }
  | { action: 'remove'; id: string }
  | { action: 'tools'; id: string }
  | { action: 'invoke'; id: string; input: string; tool?: string }
export type RemoteTool = { name: string; description: string; schema: string }
export type ConnectionResult = {
  entries: Connection[]
  tools?: RemoteTool[]
  output?: string
  file?: string
  asset?: import('./types').Asset
}
