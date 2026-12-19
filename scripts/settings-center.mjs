// All files belong to this temporary profile. Replace service requests in
// Electron's main process and deny network access from the renderer.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const executablePath = process.env.CUTFLOW_APP
if (!executablePath && existsSync(resolve('.env')))
  throw Error('使用 CUTFLOW_APP 测试打包应用，避免载入开发机的 .env')
const profile = await mkdtemp(join(tmpdir(), 'cutflow-设置检测-'))
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^CUTFLOW_(ASR|LLM|WHISPER)_/.test(name)),
)
const config = join(profile, 'cutflow.env')
const local = join(profile, '临时模型.bin')
const proxy = join(profile, 'proxies', 'a'.repeat(64) + '.poster.jpg')
const proof = join(profile, 'proofs-v1', 'b'.repeat(64) + '.mp4')
const analysis = join(profile, 'transcripts-v1', 'cutflow-whisper-v1-' + 'c'.repeat(64) + '.json')
const original = join(profile, 'proxies', '原片.mp4')
const secret = 'test-key-never-exposed'
let app
const errors = []
const calls = () => app.evaluate(() => globalThis.testCalls)
const start = async () => {
  app = await electron.launch({
    executablePath,
    env,
    args: ['--mute-audio', '--user-data-dir=' + profile, ...(executablePath ? [] : [resolve('.')])],
  })
  await app.evaluate(({ dialog }, local) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [local] })
    globalThis.testCalls = []
    globalThis.fetch = async (url, req) => {
      const path = String(url)
      globalThis.testCalls.push({
        path,
        redirect: req.redirect,
        authenticated: req.headers.has('authorization'),
      })
      if (path === 'https://chat.invalid/v1/chat/completions')
        return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] })
      if (path === 'https://speech.invalid/v1/audio/transcriptions') return Response.json({ segments: [] })
      return new Response(null, { status: 400 })
    }
  }, local)
  const page = await app.firstWindow()
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route(/^https?:/, (route) => {
    errors.push(route.request().url())
    return route.abort()
  })
  page.setDefaultTimeout(10000)
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await page.getByTitle('设置中心', { exact: true }).click()
  const dialog = page.locator('dialog[open]')
  await dialog.getByLabel('识别方式').waitFor()
  const click = (name) => dialog.getByRole('button', { name, exact: true }).click()
  const saved = () => dialog.getByText('设置已保存，新任务即刻生效。', { exact: true }).waitFor()
  const save = async () => {
    await click('保存设置')
    await saved()
  }
  const test = async () => {
    await click('测试连接')
    await dialog.getByRole('status').filter({ hasText: '连接成功' }).waitFor()
  }
  return { page, dialog, click, save, test }
}
try {
  for (const dir of ['proxies', 'proofs-v1', 'transcripts-v1'])
    await mkdir(join(profile, dir), { mode: 0o700 })
  for (const file of [proxy, proof, analysis, original]) await writeFile(file, 'owned test file')
  const model = Buffer.alloc(1024 ** 2)
  model.write('lmgg')
  await writeFile(local, model)
  await writeFile(
    config,
    'CUTFLOW_LLM_URL=https://chat.invalid/v1\nCUTFLOW_LLM_MODEL=test\nCUTFLOW_LLM_KEY=' + secret + '\n',
  )
  {
    const { page, dialog, click, save, test } = await start()
    const mode = dialog.getByLabel('识别方式')
    await mode.selectOption('local')
    await click('选择本地模型')
    await dialog.getByText(local, { exact: true }).waitFor()
    await save()
    assert.equal((await page.evaluate(() => window.cutflow.capabilities())).asr, 'local')
    await click('环境检测')
    await dialog.getByText('FFmpeg', { exact: true }).waitFor()
    await dialog.getByText('可用磁盘空间', { exact: true }).waitFor()
    await dialog.getByText('临时模型.bin · GGML 文件头可读', { exact: true }).waitFor()
    if (process.env.CUTFLOW_SETTINGS_SHOT)
      await page.screenshot({ path: process.env.CUTFLOW_SETTINGS_SHOT, scale: 'css' })
    await click('缓存管理')
    await click('清理媒体代理与缩略图')
    await click('清理合成预览')
    await click('清理转录与静音分析')
    await dialog.getByText(/合计 0 B/).waitFor()
    for (const file of [proxy, proof, analysis]) assert(!existsSync(file))
    assert.equal(await readFile(original, 'utf8'), 'owned test file')
    await click('剪辑模型')
    const key = dialog.getByLabel('访问密钥（可选）')
    assert.equal(await key.getAttribute('type'), 'password')
    assert.equal(await key.inputValue(), '')
    assert(!(await dialog.innerText()).includes(secret))
    assert(
      !(await page.evaluate(async () => JSON.stringify(await window.cutflow.modelSettings()))).includes(
        secret,
      ),
    )
    await dialog.getByLabel('模型名称').fill('next-model')
    await save()
    assert.equal((await page.evaluate(() => window.cutflow.capabilities())).llm, 'next-model')
    assert.deepEqual(await calls(), [])
    await test()
    await dialog.getByLabel('服务地址').fill('https://another.invalid')
    await click('测试连接')
    await dialog.getByRole('status').filter({ hasText: '密钥' }).waitFor()
    assert.equal((await calls()).length, 1)
    await dialog.getByLabel('服务地址').fill('https://chat.invalid/v1')
    await click('语音识别')
    await mode.selectOption('remote')
    await dialog.getByLabel('服务地址').fill('https://speech.invalid/v1')
    await test()
    await save()
    assert.deepEqual(await calls(), [
      { path: 'https://chat.invalid/v1/chat/completions', redirect: 'error', authenticated: true },
      { path: 'https://speech.invalid/v1/audio/transcriptions', redirect: 'error', authenticated: false },
    ])
    await app.close()
    app = undefined
  }
  {
    const { page, dialog, click, save } = await start()
    assert.equal(await dialog.getByLabel('识别方式').inputValue(), 'remote')
    assert.equal(await dialog.getByLabel('服务地址').inputValue(), 'https://speech.invalid/v1')
    assert.deepEqual(await page.evaluate(() => window.cutflow.capabilities()), {
      asr: 'remote',
      llm: 'next-model',
    })
    await click('剪辑模型')
    await click('移除已存密钥')
    await save()
    assert(!(await readFile(config, 'utf8')).includes(secret))
    assert.deepEqual(await calls(), [])
  }
  assert.deepEqual(errors, [])
  console.log(
    'Settings center passed · local checks, masked secrets, intentional mock requests, restart and cache cleanup',
  )
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
