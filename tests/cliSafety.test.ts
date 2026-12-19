import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, writeFile, rm, readdir, symlink } from 'node:fs/promises'
import { CliError, Outputs, stamp } from '../src/cli/io'
import { parse, schema } from '../src/cli/args'
import { remote, configure } from '../src/cli/runtime'
import { credential, env } from '../src/desktop/intelligence'
import { renderSettings } from '../src/cli/delivery'
import { blank } from '../src/core/document'
const signal = new AbortController().signal
async function fixture(t: import('node:test').TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'cf-automation-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
test('a concurrent update cannot be overwritten, and newly published siblings roll back', async (t) => {
  const root = await fixture(t)
  const file = join(root, 'demo.cutflow'),
    sibling = join(root, 'demo.mp4')
  await writeFile(file, 'old')
  const out = new Outputs(signal)
  await out.write(sibling, 'result')
  await out.write(file, 'edit', await stamp(file))
  await writeFile(file, 'from another session')
  await assert.rejects(out.commit(), (e: CliError) => e.code === 'CONFLICT')
  await out.clean()
  assert.equal(await readFile(file, 'utf8'), 'from another session')
  assert.deepEqual(await readdir(root), ['demo.cutflow'])
})
test('late output conflicts, preexisting locks, and cancellation cannot clobber files', async (t) => {
  const root = await fixture(t)
  const file = join(root, 'out.cutflow')
  const out = new Outputs(signal)
  await out.write(file, 'mine')
  await writeFile(file, 'existing')
  await assert.rejects(out.commit(), (e: CliError) => e.code === 'CONFLICT')
  await out.clean()
  await writeFile(file + '.cli.lock', 'in use')
  const busy = new Outputs(signal)
  await busy.write(file, 'replace', await stamp(file))
  await assert.rejects(busy.commit(), (e: CliError) => e.code === 'CONFLICT')
  await busy.clean()
  assert.equal(await readFile(file + '.cli.lock', 'utf8'), 'in use')
  const cancel = new AbortController()
  const staged = new Outputs(cancel.signal)
  await staged.write(join(root, 'movie.mp4'), 'partial')
  cancel.abort()
  await assert.rejects(staged.commit(), /abort/i)
  await staged.clean()
  assert.deepEqual((await readdir(root)).sort(), ['out.cutflow', 'out.cutflow.cli.lock'])
  assert.equal(await readFile(file, 'utf8'), 'existing')
  if (process.platform !== 'win32') {
    await symlink(file, join(root, 'link.cutflow'))
    await assert.rejects(stamp(join(root, 'link.cutflow')), /链接/)
  }
})
test('unknown, repeated or irrelevant options fail before running commands', () => {
  assert.throws(() => parse(['edit', 'project.cutflow', '--forse']), CliError)
  assert.throws(() => parse(['edit', 'project.cutflow', '--out', 'a', '-o', 'b']), /重复/)
  assert.throws(() => parse(['export', 'project.cutflow', '--apply']), /不支持/)
  assert.throws(() => parse(['constructor']), /未知/)
  assert.equal(parse(['create', '--', '-demo.cutflow']).args![0], '-demo.cutflow')
  assert(schema().commands.some((v) => v.id === 'creative'))
  assert.throws(() => renderSettings(blank(), { height: 480 }))
  assert.throws(() => renderSettings(blank(), { ffmpegOptions: '...' }))
})
test('remote services require a grant, isolate keys and redact responses including field names', async (t) => {
  const root = await fixture(t)
  const oldEnv = process.env
  process.env = { PATH: oldEnv.PATH }
  t.after(() => {
    process.env = oldEnv
    credential('JSON_KEY')
  })
  const config = join(root, 'services.env')
  await writeFile(config, 'CUTFLOW_JSON_URL=https://example.invalid/post\nCUTFLOW_JSON_KEY=hidden-token\n')
  const args = process.argv
  process.argv = [args[0], args[1] || 'package.json']
  t.after(() => {
    process.argv = args
  })
  await configure(config, signal)
  assert.equal(process.env.CUTFLOW_JSON_KEY, undefined)
  assert.equal(env('JSON_KEY'), 'hidden-token')
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    calls++
    assert.equal(url, 'https://example.invalid/post')
    assert.equal(opts.redirect, 'error')
    assert.equal(new Headers(opts.headers).get('authorization'), 'Bearer hidden-token')
    return Response.json(calls === 1 ? { nested: ['hidden-token'] } : { 'hidden-token': 1 })
  })
  await assert.rejects(remote('json', false, '{}', signal), (e: CliError) => e.exit === 4)
  assert.equal(calls, 0)
  assert.deepEqual(await remote('json', true, '{}', signal), { nested: ['[已隐藏]'] })
  await assert.rejects(remote('json', true, '{}', signal), /字段名/)
  process.env.CUTFLOW_JSON_URL = 'https://second.invalid'
  await configure(config, signal)
  assert.equal(env('JSON_KEY'), undefined)
  process.env.CUTFLOW_JSON_KEY = 'mock\nbadvalue'
  await assert.rejects(configure(undefined, signal), (e: Error) => !e.message.includes('badvalue'))
})
