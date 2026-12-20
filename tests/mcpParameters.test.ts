import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from '../src/cli/args'
import { CliError } from '../src/cli/io'
import { mcpTools } from '../src/cli/mcpTools'
import { parameterCatalog } from '../src/cli/parameterCatalog'

test('MCP can browse all parameters in an empty workspace without enabling execution', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cutflow-mcp-schema-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = parse(['mcp', 'serve', '--root', root])
  assert.ok(args.args)
  const { tools, invoke } = await mcpTools(args)
  const { signal } = new AbortController()
  const query = (data: unknown) => invoke('cutflow_schema', data, signal)
  const index = (await query({})) as { entries: { section: string; name: string }[] }
  assert.ok(index.entries.length)
  // Discovery should advertise kinds without inlining all step definitions.
  assert.ok(Buffer.byteLength(JSON.stringify(tools)) < Buffer.byteLength(JSON.stringify(index.entries)))
  for (const { section, name } of index.entries)
    assert.deepEqual(await query({ section, name }), parameterCatalog(section, name))
  for (const invalid of [
    null,
    [],
    { section: 'step', name: '' },
    { section: 'task', name: 12 },
    { section: 'constructor' },
    { section: 'step', name: '__proto__' },
    { section: 'step', project: 'project.cutflow' },
    { section: 'step', name: 'overlay', run: true },
  ])
    await assert.rejects(query(invalid), (error) => error instanceof CliError && error.code === 'USAGE')
  for (const tool of ['cutflow_plan', 'cutflow_create', 'cutflow_export'])
    await assert.rejects(invoke(tool, {}, signal), /未获启动授权/)
  assert.deepEqual(await readdir(root), [])
})
