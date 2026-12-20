import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, writeFile, readdir, mkdir, stat, symlink, link, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import {
  ModelConfig,
  loadConfig,
  patchConfig,
  validateModel,
  destination,
} from '../src/desktop/modelSettings'
import { checkConnection, inspectRuntime } from '../src/desktop/diagnostics'
import { inspectCaches } from '../src/desktop/cacheManagement'
import { cacheKey } from '../src/desktop/media/assets'
import { checkRequest, checkReply } from '../src/desktop/ipc/validation'

async function directory(work: (root: string) => Promise<void>) {
  const path = await mkdtemp(join(tmpdir(), 'cutflow-设置-'))
  try {
    await work(path)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
}
const defaults = { cli: '', model: '' }

test('settings retain secrets only for unchanged destinations and persist safely across restart', () =>
  directory(async (root) => {
    const path = join(root, 'cutflow.env')
    const initial =
      '# example\nCUTFLOW_FFMPEG=custom\nCUTFLOW_LLM_URL=https://chat.invalid/v1\nCUTFLOW_LLM_MODEL=alpha\nCUTFLOW_LLM_KEY=private-secret\n'
    await writeFile(path, initial)
    const env: Record<string, string | undefined> = {}
    const config = new ModelConfig(path, initial, {}, defaults, env)
    const first = config.view()
    assert(first.llm.hasKey)
    assert(!JSON.stringify(first).includes('private-secret'))
    checkReply('modelSettings', first)
    checkRequest('saveModels', [first.revision, first.draft])
    const { draft, revision } = first
    draft.llm.model = 'my model #1'
    draft.llm.url = 'https://another.invalid'
    assert.throws(() => config.connection(revision, 'llm', draft.llm), /密钥/)
    await assert.rejects(config.save(revision, draft), /密钥/)
    assert.equal(await readFile(path, 'utf8'), initial)
    assert.equal(env.CUTFLOW_LLM_URL, 'https://chat.invalid/v1')
    draft.llm.url = 'https://chat.invalid/v1'
    const next = await config.save(revision, draft)
    assert.equal(env.CUTFLOW_LLM_MODEL, 'my model #1')
    assert.equal(env.CUTFLOW_LLM_KEY, 'private-secret')
    assert.equal(env.CUTFLOW_FFMPEG, 'custom')
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)
    assert((await loadConfig(path)).startsWith('# example\nCUTFLOW_FFMPEG=custom\n'))
    await assert.rejects(config.save(revision, draft), /配置已变化/)
    const restarted = new ModelConfig(path, await loadConfig(path), {}, defaults, {})
    assert.deepEqual(restarted.view().draft, next.draft)
    next.draft.llm.key = null
    next.draft.useLLM = false
    const off = await config.save(next.revision, next.draft)
    assert.equal(off.llm.hasKey, false)
    assert.equal(env.CUTFLOW_LLM_URL, undefined)
    assert(!(await readFile(path, 'utf8')).includes('private-secret'))
    assert.deepEqual(await readdir(root), ['cutflow.env'])
  }))

test('local model selection is scoped to the native picker and remote mode never falls back on failure', () =>
  directory(async (root) => {
    const file = join(root, 'cutflow.env')
    const local = join(root, '中文 模型.bin')
    const bytes = Buffer.alloc(1024 ** 2)
    bytes.write('lmgg')
    await writeFile(local, bytes)
    const env: Record<string, string | undefined> = {}
    const config = new ModelConfig(file, '', {}, defaults, env)
    const first = config.view()
    first.draft.speech = 'local'
    first.draft.localModel = local
    await assert.rejects(config.save(first.revision, first.draft), /选择窗口/)
    await config.choose(local)
    const next = await config.save(first.revision, first.draft)
    assert.equal(env.CUTFLOW_WHISPER_MODEL, local)
    next.draft.speech = 'remote'
    next.draft.asr.url = 'http://127.0.0.1:8000/v1'
    const remote = await config.save(next.revision, next.draft)
    assert.equal(env.CUTFLOW_WHISPER_MODEL, undefined)
    assert.equal(env.CUTFLOW_ASR_URL, next.draft.asr.url)
    const reopened = new ModelConfig(file, await loadConfig(file), {}, defaults, {})
    assert.deepEqual(reopened.view().draft, remote.draft)
    remote.draft.speech = 'off'
    await config.save(remote.revision, remote.draft)
    assert.equal(env.CUTFLOW_ASR_URL, undefined)
    assert.equal(env.CUTFLOW_WHISPER_MODEL, undefined)
    await writeFile(local, 'invalid')
    await assert.rejects(validateModel(local), /模型文件/)
    await assert.rejects(validateModel('//server/share/whisper.bin'), /模型文件/)
  }))

test('externally managed credentials stay private and updated files or symlinks cannot be overwritten', () =>
  directory(async (root) => {
    const file = join(root, 'cutflow.env')
    const external = {
      CUTFLOW_LLM_MODEL: 'external',
      CUTFLOW_LLM_URL: 'https://test.invalid/v1',
      CUTFLOW_LLM_KEY: 'secret',
    }
    const env: Record<string, string | undefined> = {}
    const config = new ModelConfig(file, '', external, defaults, env)
    const first = config.view()
    assert(first.llm.locked && !first.asr.locked)
    first.draft.llm.model = 'other'
    assert.throws(() => config.connection(first.revision, 'llm', first.draft.llm), /启动环境/)
    const next = await config.save(first.revision, first.draft)
    assert.equal(env.CUTFLOW_LLM_MODEL, 'external')
    assert(!(await loadConfig(file)).includes('CUTFLOW_LLM'))
    await writeFile(file, '# independently changed')
    await assert.rejects(config.save(next.revision, next.draft), /其他程序/)
    assert.equal(await loadConfig(file), '# independently changed')
    const alias = join(root, 'alias')
    await symlink(file, alias)
    await assert.rejects(loadConfig(alias), /无法安全/)
    const sensitive = 'CUTFLOW_ASR_URL=https://person:pass@service.invalid/path?api_key=secret'
    assert.equal(new ModelConfig(file, sensitive, {}, defaults, {}).view().draft.asr.url, '')
  }))

test('settings reject malicious values, invalid IPC payloads and endpoint redirects', () => {
  const first = new ModelConfig('unused', '', {}, defaults, {}).view()
  for (const url of [
    'http://public.invalid',
    'file:///tmp/local',
    'https://test.invalid?key=secret',
    'https://a:b@test.invalid',
    'https://test.invalid/#abc',
  ])
    assert.throws(() => destination('llm', url))
  assert.equal(destination('llm', 'http://[::1]:8888/'), 'http://[::1]:8888/v1/chat/completions')
  assert.throws(() => checkRequest('saveModels', [first.revision, { ...first.draft, speech: 'external' }]))
  assert.throws(() =>
    checkRequest('testService', [first.revision, 'llm', { ...first.draft.llm, key: 'test\nINJECT=1' }]),
  )
  assert.throws(() => checkRequest('cleanCache', ['../../home']))
  first.draft.llm.key = 'secret'
  assert.throws(() => checkReply('modelSettings', first))
  assert.throws(() => patchConfig('', { LLM_MODEL: 'first\nCUTFLOW_FFMPEG=bad' }))
  assert.throws(() => patchConfig('X="line1\nCUTFLOW_LL' + 'M_URL=bad\nline3"', { LLM_URL: 'changed' }))
  assert.equal(parseEnv(patchConfig('', { ASR_KEY: 'token#123=' })).CUTFLOW_ASR_KEY, 'token#123=')
})

test('explicit connectivity checks use synthetic inputs, reject redirects and mask upstream errors', async (t) => {
  const sent: RequestInit[] = []
  const responses = [
    Response.json({ choices: [{ message: { content: '{"ok":true}' } }] }),
    Response.json({ segments: [] }),
    new Response('secret: internal prompt', { status: 401 }),
    Response.json({ text: 'secret' }),
    Response.json({ choices: [{ message: { content: 'unexpected' } }] }),
  ]
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    sent.push(init)
    return responses.shift()!
  })
  const run = (service: 'asr' | 'llm') =>
    checkConnection(
      service,
      { url: 'https://test.invalid/v1', key: 'example', model: 'fake' },
      AbortSignal.timeout(1000),
    )
  assert.match(await run('llm'), /成功/)
  assert.match(await run('asr'), /成功/)
  for (const req of sent) {
    assert.equal(req.redirect, 'error')
    assert.equal((req.headers as Headers).get('authorization'), 'Bearer example')
  }
  const text = JSON.parse(sent[0].body as string)
  assert.equal(text.messages.length, 1)
  const audio = (sent[1].body as FormData).get('file') as Blob
  const bytes = Buffer.from(await audio.arrayBuffer())
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF')
  assert(bytes.subarray(44).every((v) => v === 0))
  await assert.rejects(
    run('llm'),
    (e) => e instanceof Error && e.message.includes('401') && !e.message.includes('secret'),
  )
  await assert.rejects(run('asr'), /分段时间戳/)
  await assert.rejects(run('llm'), /JSON/)
})

test('inspection uses local binaries only and reports unavailable model separately', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected network')
  })
  const result = await inspectRuntime(tmpdir(), '', AbortSignal.timeout(15000))
  assert.equal(network.mock.callCount(), 0)
  assert.equal(result.find((r) => r.label === '本地模型')?.ok, false)
  assert(result.find((r) => r.label === '系统')?.ok)
  if (process.env.CUTFLOW_TEST_RUNTIME)
    for (const name of ['FFmpeg', 'FFprobe', '视频滤镜', '视频编码'])
      assert(result.find((r) => r.label === name)?.ok, name)
  checkReply('inspectRuntime', result)
})

test('cache management preserves live assets, busy previews, foreign files, links and queued sources', () =>
  directory(async (root) => {
    const dirs = {
      proxies: join(root, 'p'),
      proofs: join(root, 'v'),
      analysis: join(root, 't'),
      segments: join(root, 'segments'),
    }
    for (const dir of Object.values(dirs)) await mkdir(dir, { mode: 0o700 })
    const file = (dir: string, id: string, ext = '.mp4') => join(dir, id.repeat(64) + ext)
    const active = file(dirs.proxies, 'a')
    const proxy = file(dirs.proxies, 'b')
    const queue = file(dirs.proxies, 'c')
    const unowned = join(dirs.proxies, 'test.cutflow')
    const output = file(dirs.proofs, 'a')
    const segments = ['.mp4', '.m4a', '.json'].map((ext) => file(dirs.segments, 'b', ext))
    for (const path of segments) await writeFile(path, 'render')
    const foreign = join(root, '原片')
    const pending = file(dirs.proxies, 'f', '.mp4.tmp')
    const analysis = join(dirs.analysis, 'cutflow-whisper-v1-' + 'b'.repeat(64) + '.json')
    for (const path of [active, proxy, queue, unowned, output, foreign, pending, analysis])
      await writeFile(path, 'test')
    const poster = join(dirs.proxies, (await cacheKey(active)) + '.poster.jpg')
    await writeFile(poster, 'test')
    await symlink(foreign, file(dirs.proxies, 'd'))
    await link(foreign, file(dirs.proxies, 'e'))
    let busy = true
    const store = { dirs, busy: () => busy, files: () => ({ active: [active], paths: [queue] }) }
    const before = await inspectCaches(store)
    checkReply('cacheUsage', before)
    assert.equal(before[0].bytes, 16)
    await assert.rejects(inspectCaches(store, 'proxies'), /正在使用/)
    busy = false
    const after = await inspectCaches(store, 'proxies')
    assert.equal(after[0].bytes, 12)
    assert.equal(after[0].retained, 12)
    await assert.rejects(readFile(proxy))
    // The active basename uses the same digest as the proof and protects it, too.
    await inspectCaches(store, 'proofs')
    await inspectCaches(store, 'segments')
    for (const path of segments) await assert.rejects(readFile(path))
    await inspectCaches(store, 'analysis')
    await assert.rejects(readFile(analysis))
    for (const path of [active, queue, poster, unowned, output, foreign, pending])
      assert.equal(await readFile(path, 'utf8'), 'test')
    const alias = join(root, 'symlink')
    await symlink(dirs.proxies, alias, 'dir')
    await assert.rejects(
      inspectCaches({ ...store, dirs: { ...dirs, proxies: alias } }, 'proxies'),
      /缓存目录/,
    )
  }))

test('launch overrides never forward saved keys and unrelated edits preserve manual service URLs', () =>
  directory(async (root) => {
    const path = join(root, 'cutflow.env')
    const source =
      'CUTFLOW_LLM_URL=https://original.invalid/v1?token=private\nCUTFLOW_LLM_KEY=original-key\nCUTFLOW_LLM_MODE=off\nCUTFLOW_LLM_MODEL=test\nCUTFLOW_ASR_MODE=off\nCUTFLOW_ASR_URL=https://speech.invalid\n'
    await writeFile(path, source)
    const changed = new ModelConfig(path, source, { CUTFLOW_LLM_URL: 'https://other.invalid' }, defaults, {})
    assert(!changed.view().llm.hasKey)
    const launch = new ModelConfig(
      path,
      source,
      { CUTFLOW_LLM_KEY: 'launch-key', CUTFLOW_ASR_KEY: 'speech-key' },
      defaults,
      {},
    )
    assert.equal(launch.view().draft.speech, 'off')
    assert.equal(launch.view().draft.useLLM, false)
    const editing = new ModelConfig(path, source, {}, defaults, {})
    const { revision, draft } = editing.view()
    assert.equal(draft.llm.url, '')
    draft.speech = 'remote'
    await editing.save(revision, draft)
    assert((await loadConfig(path)).includes('https://original.invalid/v1?token=private'))
  }))
