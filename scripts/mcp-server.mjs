import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const cwd = await mkdtemp(join(tmpdir(), 'cutflow MCP 测试-'))
const root = join(cwd, 'workspace')
const cli = process.env.CUTFLOW_CLI || process.execPath
const script = process.env.CUTFLOW_CLI ? [] : [resolve('dist/cli.cjs')]
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CUTFLOW_|ELECTRON_|NODE_OPTIONS)/.test(k)),
  ),
  CUTFLOW_JOBS_DIR: join(cwd, 'jobs'),
  HOME: cwd,
}
async function session(flags, test) {
  const child = spawn(cli, [...script, 'mcp', 'serve', '--root', root, ...flags], {
    env,
    cwd,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const timeout = setTimeout(() => child.kill('SIGKILL'), 60000)
  const ended = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let seq = 0
  function write(data) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
  }
  async function ask(method, params = {}) {
    const id = ++seq
    write({ id, method, params })
    const msg = JSON.parse((await lines.next()).value)
    assert.equal(msg.id, id)
    assert.equal(msg.jsonrpc, '2.0')
    return msg
  }
  const call = async (name, args = {}, fail = false) => {
    const result = (await ask('tools/call', { name: 'cutflow_' + name, arguments: args })).result
    assert(result)
    assert.equal(!!result.isError, fail, JSON.stringify(result).slice(0, 500))
    if (!fail) assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
    return result.structuredContent
  }
  try {
    assert.equal((await ask('tools/list')).error.code, -32002)
    const hello = await ask('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0' },
    })
    assert.equal(hello.result.serverInfo.name, 'cutflow')
    write({ method: 'notifications/initialized' })
    const { tools } = (await ask('tools/list')).result
    await test(
      tools.map((t) => t.name),
      call,
      ask,
      tools,
    )
  } finally {
    child.stdin.end()
    const [code] = await ended
    clearTimeout(timeout)
    assert.equal(code, 0)
  }
}
try {
  await mkdir(root)
  await copyFile(resolve('samples/veo_sea.mp4'), join(root, 'a.mp4'))
  await copyFile(resolve('resources/stickers/heart.gif'), join(root, 'heart.gif'))
  const outside = join(cwd, 'outside.mp4')
  await copyFile(resolve('samples/veo_rain.mp4'), outside)
  const doc = { project: 'demo.cutflow', revision: 1 }
  const sticker = { project: '贴纸.cutflow', revision: 1 }
  await session(['--allow-write', '--allow-export'], async (tools, call) => {
    assert(!tools.includes('cutflow_plan'))
    const create = { destination: doc.project, inputs: ['a.mp4'] }
    await call('create', { ...create, inputs: ['../outside.mp4'] }, true)
    await call('create', { ...create, destination: '../bad.cutflow' }, true)
    if (process.platform !== 'win32') {
      await symlink(outside, join(root, 'link.mp4'))
      await call('create', { ...create, inputs: ['link.mp4'] }, true)
      await symlink(cwd, join(root, 'other'), 'dir')
      await call('create', { ...create, destination: 'other/new.cutflow' }, true)
    }
    const p = await call('create', create)
    assert.equal(p.revision, 1)
    assert(!JSON.stringify(p).includes(root))
    await call('create', { destination: sticker.project, inputs: ['a.mp4', 'heart.gif'] })
    const projectFile = join(root, doc.project)
    const first = await readFile(projectFile, 'utf8')
    const bad = JSON.parse(first)
    bad.assets[0].path = outside
    delete bad.assets[0].fingerprint
    await writeFile(join(root, 'external.cutflow'), JSON.stringify(bad))
    await call('info', { project: 'external.cutflow' }, true)
    const split = JSON.parse(first)
    split.fps = 30
    split.sequence.push(split.sequence[0])
    split.ranges = [
      { in: 0, out: 2 },
      { in: 2, out: 4 },
    ]
    await writeFile(join(root, 'split.cutflow'), JSON.stringify(split))
    const roll = await call('preview', {
      project: 'split.cutflow',
      revision: 1,
      steps: [{ kind: 'roll', clip: 1, edge: 'end', frames: -15 }],
    })
    assert.equal(roll.before.duration, roll.after.duration)
    assert.deepEqual(roll.changes, [])
    assert.deepEqual(roll.before.ranges, split.ranges)
    assert.deepEqual(roll.after.ranges, [
      { in: 0, out: 1.5 },
      { in: 1.5, out: 4 },
    ])
    const preview = await call('preview', { ...doc, steps: [{ kind: 'cut', start: 0, end: 1 }] })
    assert.equal(preview.before.duration - preview.after.duration, 1)
    const draft = { proposal: preview.proposal, destination: 'approved.cutflow' }
    await call('apply', { ...draft, destination: doc.project }, true)
    assert.equal((await call('apply', draft)).revision, 2)
    assert.equal(await readFile(projectFile, 'utf8'), first)
    await call('apply', { ...draft, destination: 'again.cutflow' }, true)
    const exportArgs = {
      project: draft.destination,
      revision: 2,
      destination: '片段.mp4',
      options: { height: 720, start: 0, end: 1 },
    }
    await call('export', { ...exportArgs, revision: 1 }, true)
    const { id } = await call('export', exportArgs)
    await call('job_status', { id: 'job_fake' }, true)
    let status
    for (let i = 0; i < 250; i++) {
      status = await call('job_status', { id })
      if (['done', 'failed', 'interrupted'].includes(status.status)) break
      await sleep(120)
    }
    assert.equal(status.status, 'done', JSON.stringify(status))
    assert((await stat(join(root, '片段.mp4'))).size > 500)
  })
  await session([], async (tools, call, ask, definitions) => {
    assert.deepEqual(tools, [
      'cutflow_schema',
      'cutflow_info',
      'cutflow_preflight',
      'cutflow_inspect',
      'cutflow_preview',
    ])
    assert.equal((await ask('tools/call', { name: 'cutflow_create', arguments: {} })).error.code, -32602)
    assert.equal((await call('info', { project: doc.project })).revision, 1)
    const check = await call('preflight', { ...doc, options: { start: 0, end: 1 } })
    assert.equal(check.canExport, true)
    assert.equal((await call('preflight', { ...doc, options: { end: 999999 } })).canExport, false)
    await call('preflight', { ...doc, revision: 42 }, true)
    const scan = await call('inspect', { file: '片段.mp4' })
    assert.equal(scan.file, '片段.mp4')
    assert(Math.abs(scan.duration - 1) < 0.1)
    assert(Array.isArray(scan.issues))
    assert(!JSON.stringify(scan).includes(root))
    await call('inspect', { file: '../片段.mp4' }, true)
    await call('inspect', { file: doc.project }, true)
    const catalog = await call('schema')
    assert.equal(catalog.protocol, 1)
    const schema = definitions.find((tool) => tool.name === 'cutflow_schema').inputSchema
    const preview = definitions.find((tool) => tool.name === 'cutflow_preview').inputSchema
    assert.deepEqual(schema.required, [])
    assert.deepEqual(schema.properties.section.enum, ['step', 'task', 'creative', 'effect'])
    for (const section of schema.properties.section.enum) {
      const { entries } = await call('schema', { section })
      assert(entries.length)
      assert.deepEqual(
        entries,
        catalog.entries.filter((entry) => entry.section === section),
      )
      assert(entries.every((entry) => !('schema' in entry) && !('example' in entry)))
      if (section === 'step')
        assert.deepEqual(
          preview.properties.steps.items.properties.kind.enum.slice().sort(),
          entries.map((entry) => entry.name).sort(),
        )
    }
    const overlay = await call('schema', { section: 'step', name: 'overlay' })
    const cliSchema = execFileSync(cli, [...script, 'schema', 'step', 'overlay', '--json'], {
      env,
      cwd,
      encoding: 'utf8',
    })
    assert.deepEqual(overlay, JSON.parse(cliSchema).result)
    assert.equal(overlay.example.assetId, '@2')
    assert.equal(overlay.example.start, 0)
    assert.equal(overlay.example.end, 1.5)
    await call('schema', { name: 'overlay' }, true)
    await call('schema', { section: 'unknown' }, true)
    await call('schema', { section: 'step', name: 'unknown' }, true)
    const path = join(root, sticker.project)
    const before = await readFile(path, 'utf8')
    const trial = await call('preview', { ...sticker, steps: [overlay.example] })
    assert.equal(trial.canSave, false)
    assert.equal(trial.before.assets[1].gif, true)
    assert.equal(trial.changes[0].assetId, trial.before.assets[1].id)
    assert.equal(trial.changes[0].kind, 'overlay')

    const invalid = { ...overlay.example, layer: { ...overlay.example.layer, track: 9 } }
    const failure = async (step) => {
      const args = { ...sticker, steps: [{ kind: 'caption', start: 0, end: 1, text: 'secretCaption' }, step] }
      const { result } = await ask('tools/call', { name: 'cutflow_preview', arguments: args })
      assert.equal(result.isError, true)
      assert.equal(result.content[0].type, 'text')
      assert(!JSON.stringify(result).includes(root))
      assert(!JSON.stringify(result).includes('secret'))
      return result
    }
    const result = await failure(invalid)
    assert.match(result.content[0].text, /steps\[1\]\.layer\.track/)
    assert.deepEqual(result.structuredContent.error, { code: 'USAGE', path: 'steps[1].layer.track', step: 2 })
    await failure({ ...overlay.example, layer: { ...overlay.example.layer, secretField: true } })
    await failure({ ...overlay.example, assetId: 'secretAsset' })
    assert.equal(await readFile(path, 'utf8'), before)
  })
  console.log(
    'MCP stdio passed · negotiation, workspace checks, read-only schema, GIF preview, field errors, save as, background export',
  )
} finally {
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
}
