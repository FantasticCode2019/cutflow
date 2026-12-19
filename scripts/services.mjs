// Exercise Electron's actual bridge and forms with generated speech and mock
// endpoints. Never activate a real microphone or contact configured accounts.
import { _electron as electron } from 'playwright-core'
import { mkdtemp, readFile, rm, writeFile, unlink } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-services-'))
const executablePath = process.env.CUTFLOW_APP
const audio = join(dir, 'voice.mp3')
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^CUTFLOW_(LLM|WHISPER|ASR)_/.test(k)),
)
const errors = []
let app
try {
  const bytes = execFileSync(env.CUTFLOW_FFMPEG || 'ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=d=1',
    '-f',
    'mp3',
    '-',
  ])
  await writeFile(
    join(dir, 'cutflow.env'),
    'CUTFLOW_LLM_URL=https://llm.invalid/v1\nCUTFLOW_LLM_MODEL=test\nCUTFLOW_LLM_KEY=mock-llm\n',
  )
  app = await electron.launch({
    executablePath,
    args: ['--mute-audio', '--user-data-dir=' + dir, ...(executablePath ? [] : [resolve('.')])],
    env: {
      ...env,
      CUTFLOW_ASR_URL: 'https://speech.invalid/v1',
      CUTFLOW_ASR_MODE: 'remote',
    },
  })
  await app.evaluate(
    ({ dialog }, { audio, mp3 }) => {
      dialog.showMessageBoxSync = () => 1
      dialog.showSaveDialog = async () => ({ filePath: audio, canceled: false })
      globalThis.allow = false
      globalThis.calls = []
      dialog.showMessageBox = async () => ({ response: globalThis.allow ? 1 : 0 })
      globalThis.fetch = async (url, req) => {
        const path = String(url)
        const chat = path.startsWith('https://llm.invalid/')
        if (
          req.redirect !== 'error' ||
          req.headers.get('Authorization') !== (chat ? 'Bearer mock-llm' : null)
        )
          throw Error('credential boundary')
        globalThis.calls.push(path)
        if (path === 'https://speech.invalid/v1/audio/transcriptions')
          return Response.json({ text: '原声音量改为四成' })
        const q = JSON.parse(req.body)
        if (path === 'https://synth.invalid/v1/audio/speech' && q.input === '配音测试')
          return new Response(Buffer.from(mp3, 'base64'))
        if (path === 'https://tool.invalid/post') return Response.json({ echo: q.n })
        if (chat) {
          const output = q.messages[0].content.includes('工具 schema')
            ? { arguments: { n: 42 } }
            : { operations: [{ kind: 'volume', start: 0, end: 2, value: 0.4 }] }
          return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] })
        }
        if (path === 'https://tool.invalid/mcp') {
          if (!q.id) return new Response(null, { status: 202 })
          const result =
            q.method === 'initialize'
              ? { protocolVersion: '2025-11-25', capabilities: { tools: {} } }
              : q.method === 'tools/list'
                ? { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }
                : { structuredContent: { called: q.params.name, n: q.params.arguments.n } }
          return Response.json({ jsonrpc: '2.0', id: q.id, result })
        }
        throw Error('unrecognized URL')
      }
    },
    { audio, mp3: bytes.toString('base64') },
  )
  const page = await app.firstWindow()
  page.setDefaultTimeout(14000)
  page.on('pageerror', (e) => errors.push(String(e)))
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const label = (name) =>
    name === '指令模式'
      ? page.getByLabel(name, { exact: true })
      : page.locator('.connections').getByLabel(name)
  const result = label('服务结果')
  const check = async (expected) => result.filter({ hasText: expected }).waitFor()
  await click('打开示例工程')
  await label('指令模式').waitFor()
  assert.equal(await label('指令模式').inputValue(), 'llm')
  await click('设置中心')
  await click('API 与 MCP')
  async function add(name, kind, url) {
    const selection = label('已存连接')
    await selection.selectOption('')
    await label('连接名称').fill(name)
    await label('接口类型').selectOption(kind)
    await label('服务地址').fill(url)
    if (kind === 'tts') await label('配音模型').fill('voice-test')
    await click('保存连接')
    await check('连接已保存')
  }
  await add('Test JSON', 'json', 'https://tool.invalid/post')
  await label('请求参数 · JSON 对象').fill('{"n":6}')
  await click('发送请求')
  await page.getByRole('status').filter({ hasText: '已取消发送' }).waitFor()
  assert.deepEqual(await app.evaluate(() => globalThis.calls), [])
  await app.evaluate(() => {
    globalThis.allow = true
  })
  await click('发送请求')
  await check('"echo": 6')
  await add('Test MCP', 'mcp', 'https://tool.invalid/mcp')
  await click('读取 MCP 工具')
  await label('让剪辑模型拟定参数（可选）').fill('设置为 42')
  await click('生成参数草稿')
  await check('核对参数')
  assert.equal(JSON.parse(await label('请求参数 · JSON 对象').inputValue()).n, 42)
  await click('调用所选工具')
  await check('"called": "echo"')
  await add('Test TTS', 'tts', 'https://synth.invalid/v1')
  await label('配音文案').fill('配音测试')
  await writeFile(audio, 'keep')
  await click('生成配音并导入')
  await page.getByRole('status').filter({ hasText: '已有文件不会被覆盖' }).waitFor()
  assert.equal(await readFile(audio, 'utf8'), 'keep')
  assert(!(await app.evaluate(() => globalThis.calls)).some((s) => s.includes('/audio/speech')))
  await unlink(audio)
  await click('生成配音并导入')
  await check('已保存并加入素材库')
  assert.deepEqual(await readFile(audio), bytes)
  assert.equal(JSON.parse(await readFile(join(dir, 'connections.json'), 'utf8')).length, 3)
  await page.locator('.pref-footer').getByRole('button', { name: '关闭' }).click()
  await page.getByText('voice.mp3', { exact: true }).first().waitFor()
  await page.evaluate(() => {
    window.confirm = () => true
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext()
      await ctx.resume()
      const stream = ctx.createMediaStreamDestination(),
        source = ctx.createOscillator()
      source.connect(stream)
      source.start(ctx.currentTime + 0.1)
      source.stop(ctx.currentTime + 0.8)
      window.voiceStream = stream.stream
      window.testContext = ctx
      return stream.stream
    }
  })
  await click('连续语音')
  await page
    .getByText(/原声音量.*40%/)
    .first()
    .waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !window.voiceStream.active)
  const share = page.getByLabel(/本次附带最近指令/)
  await share.check()
  await click('设置中心')
  await click('剪辑模型')
  await click('移除已存密钥')
  await page.locator('dialog[open]').getByLabel('服务地址').fill('https://second.invalid/v1')
  await click('保存设置')
  await page.getByText('设置已保存，新任务即刻生效。', { exact: true }).waitFor()
  await page.locator('.pref-footer').getByRole('button', { name: '关闭' }).click()
  assert.equal(await label('指令模式').inputValue(), 'llm')
  assert.equal(await share.isChecked(), false)
  const calls = await app.evaluate(() => globalThis.calls)
  assert(calls.includes('https://speech.invalid/v1/audio/transcriptions'))
  assert.equal(calls.filter((url) => url === 'https://llm.invalid/v1/chat/completions').length, 2)
  assert.deepEqual(errors, [])
  console.log(
    'Service settings, denied request, TTS import, REST, MCP, LLM arguments, continuous synthetic speech and model editing passed',
  )
} catch (e) {
  if (app)
    console.error(
      await app.evaluate(() => globalThis.calls),
      await app
        .windows()[0]
        ?.evaluate(() => document.body.innerText.slice(-430))
        .catch(() => null),
    )
  throw e
} finally {
  await app?.close()
  await rm(dir, { recursive: true, force: true })
}
