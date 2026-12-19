// Test an isolated profile with synthetic footage and an in-process provider.
// No calls are sent to an external model.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'

const executablePath = process.env.CUTFLOW_APP
const dir = await mkdtemp(join(tmpdir(), 'cutflow-智能创作-'))
const file = join(dir, '创作.cutflow')
const errors = []
let app, page
const ff = (...args) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args])
const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
const studio = async () => {
  await page.getByTitle('智能创作', { exact: true }).click()
  await page.locator('.creation').waitFor()
}
const calls = () => app.evaluate(() => globalThis.creativeCalls)
const closed = async () => page.locator('dialog[open] .creation').waitFor({ state: 'hidden' })
const start = async () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^CUTFLOW_(ASR|LLM|WHISPER)_/.test(k)),
  )
  app = await electron.launch({
    executablePath,
    env: {
      ...env,
      CUTFLOW_LLM_MODE: 'remote',
      CUTFLOW_LLM_URL: 'https://vision.invalid/v1',
      CUTFLOW_LLM_MODEL: 'fixture',
      CUTFLOW_LLM_KEY: 'fixture-key',
    },
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  await app.evaluate(({ dialog, BrowserWindow }, file) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(1320, 860)
    win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
    dialog.showMessageBoxSync = () => 1
    dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
    dialog.showSaveDialog = async () => ({ filePath: file, canceled: false })
    globalThis.creativeCalls = []
    globalThis.allowCreative = false
    dialog.showMessageBox = async (_win, options) => {
      if (!options.buttons.includes('确认发送')) return { response: 1 }
      globalThis.creativeCalls.push('ask')
      return { response: globalThis.allowCreative ? 1 : 0 }
    }
    globalThis.fetch = async (url, req) => {
      const { messages, model } = JSON.parse(req.body)
      if (
        String(url) !== 'https://vision.invalid/v1/chat/completions' ||
        model !== 'fixture' ||
        req.redirect !== 'error' ||
        req.headers.get('Authorization') !== 'Bearer fixture-key' ||
        req.body.includes('private-source') ||
        req.body.includes('fixture-key')
      )
        throw Error('unexpected endpoint or data')
      const body = messages[1].content
      let result
      if (Array.isArray(body)) {
        const input = JSON.parse(body[0].text)
        if (
          body.length !== 4 ||
          input.frames.length !== 3 ||
          !body.slice(1).every((p) => p.image_url.url.startsWith('data:image/jpeg;base64,'))
        )
          throw Error('unexpected storyboard')
        globalThis.creativeCalls.push('scenes')
        result = {
          descriptions: input.frames.map(({ id }) => ({
            id,
            text: ['开场黑屏', '白色设置面板', '红色结束画面'][id - 1],
          })),
        }
      } else {
        const input = JSON.parse(body)
        if (input.query) {
          globalThis.creativeCalls.push('searchScenes')
          result = { ids: [2] }
        } else if (input.shots) {
          globalThis.creativeCalls.push('highlights')
          result = { ids: [3] }
        } else if (input.cuts) {
          globalThis.creativeCalls.push('beats')
          result = { matches: input.cuts.map(({ id, nearby }) => ({ id, beat: nearby[0] })) }
        } else if (input.script) {
          globalThis.creativeCalls.push('animation')
          result = { layers: [{ start: 0, end: 1.2, style: 'chapter', text: '测试片头' }] }
        } else throw Error('unknown request')
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] })
    }
  }, file)
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route(/^https?:/, (route) => {
    errors.push('unexpected network')
    return route.abort()
  })
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.video-lane .clip').nth(2).waitFor()
}
try {
  const video = join(dir, 'private-source.mp4'),
    track = join(dir, 'private-source.wav')
  ff(
    '-f',
    'lavfi',
    '-i',
    'color=black:s=320x180:r=24:d=2[a];color=white:s=320x180:r=24:d=2[b];color=red:s=320x180:r=24:d=2[c];[a][b][c]concat=n=3:v=1:a=0',
    '-c:v',
    'libx264',
    video,
  )
  ff(
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=if(lt(mod(t+0.25\\,0.5)\\,0.05)\\,0.8*sin(2*PI*80*t)\\,0):s=8000:d=6',
    track,
  )
  await writeFile(
    file,
    JSON.stringify({
      version: 4,
      revision: 0,
      name: '创作测试',
      ratio: '16:9',
      assets: [
        { id: 'v', path: video },
        { id: 'm', path: track },
      ],
      sequence: ['v'],
      operations: [
        ...[2, 4].map((at) => ({ kind: 'split', id: 'cut' + at, start: at, end: at, status: 'applied' })),
        { kind: 'music', id: 'song', assetId: 'm', status: 'applied', start: 0, end: 6, value: 0.3 },
      ],
    }),
  )
  await start()
  await studio()
  await click('建立镜头索引')
  await page
    .getByText(/已取消发送/)
    .first()
    .waitFor()
  assert.deepEqual(await calls(), ['ask'])
  await app.evaluate(() => {
    globalThis.allowCreative = true
  })
  await click('建立镜头索引')
  await page.locator('.shot').nth(2).waitFor()
  await page.getByLabel('镜头描述').fill('设置界面')
  await click('语义检索')
  await page.locator('.shot button[aria-pressed=true]').waitFor()
  assert.equal(await page.locator('.shot').count(), 1)
  assert.match(await page.locator('.shot').innerText(), /白色设置面板/)
  await click('追加当前镜头')
  await closed()
  await page.locator('.video-lane .clip').nth(3).waitFor()
  await click('撤销 ⌘/Ctrl Z')
  await studio()
  await click('演示粗剪')
  await page.locator('.shot').nth(2).waitFor()
  await page.getByLabel('保留终点').fill('1')
  await page.locator('.creation').getByRole('button', { name: '保留', exact: true }).click()
  await click('生成粗剪建议')
  await page.locator('.shot input:checked').first().waitFor()
  await click('应用粗剪')
  await closed()
  await page.waitForFunction(() => document.querySelectorAll('.video-lane .clip').length === 2)
  await click('撤销 ⌘/Ctrl Z')
  await studio()
  await click('音乐卡点')
  await click('检测节拍')
  await page.locator('.beat-choice').nth(1).waitFor()
  await click('智能卡点')
  await click('应用 2 处卡点')
  await closed()
  await page.locator('.music-lane .beat-marks').first().waitFor()
  await studio()
  await click('脚本动画')
  await page.locator('.creation textarea').fill('为开头添加章节标签')
  await click('生成动画方案')
  await page.getByLabel('图文内容 1').fill('自定义章节')
  await click('应用动画')
  await closed()
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.ok(saved.operations.some((o) => o.effect === 'graphic' && o.text === '自定义章节'))
  assert.ok(saved.operations.filter((o) => o.kind === 'speed').length >= 2)
  assert(!JSON.stringify(saved).includes('base64,'))
  assert.deepEqual(await calls(), [
    'ask',
    'ask',
    'scenes',
    'ask',
    'searchScenes',
    'ask',
    'highlights',
    'ask',
    'beats',
    'ask',
    'animation',
  ])
  await app.close()
  app = undefined
  await start()
  await studio()
  await page.locator('.shot').nth(2).waitFor()
  await page.getByLabel('镜头描述').fill('红色')
  await click('本地查词')
  assert.equal(await page.locator('.shot').count(), 1)
  assert.deepEqual(await calls(), [])
  assert.deepEqual(errors, [])
  console.log(
    'Creative tools passed · denied request, visual search, protected silent cuts, beats, editable animation, undo and offline index reuse after restart',
  )
} catch (e) {
  if (app && page)
    console.error(
      await page
        .locator('.creation')
        .first()
        .innerText({ timeout: 500 })
        .catch(() => ''),
      await calls().catch(() => []),
      errors,
    )
  throw e
} finally {
  await app?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
