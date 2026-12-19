import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-translation-'))
const subtitles = join(dir, 'source.vtt')
const output = join(dir, 'result.srt')
const executablePath = process.env.CUTFLOW_APP
let app
try {
  await writeFile(
    subtitles,
    [
      'WEBVTT',
      '00:00.100 --> 00:01.100\n<v 小夏>已经校对。</v>',
      '00:01.200 --> 00:02.400\n<v 访客>从这里出发。</v>',
      '00:02.500 --> 00:03.900\n<v 访客>去海边。</v>',
    ].join('\n\n'),
  )
  app = await electron.launch({
    executablePath,
    env: {
      ...process.env,
      CUTFLOW_LLM_URL: 'https://example.invalid/v1',
      CUTFLOW_LLM_KEY: 'fixture',
      CUTFLOW_LLM_MODEL: 'test-model',
    },
    args: [
      '--disable-gpu',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(
    ({ dialog, BrowserWindow }, { video, subtitles, output }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1060, 700)
      win.webContents.setBackgroundThrottling(false)
      if (!process.env.CUTFLOW_TRANSLATION_SCREENSHOT) win.hide()
      const calls = (globalThis.translationCalls = { prompts: [], requests: [] })
      dialog.showOpenDialog = async (_, options) => ({
        filePaths: [options.filters[0].extensions.includes('vtt') ? subtitles : video],
      })
      dialog.showSaveDialog = async () => ({ filePath: output })
      dialog.showMessageBox = async (_, options) => {
        calls.prompts.push(options)
        return { response: calls.prompts.length === 1 ? 0 : 1 }
      }
      // No network access or real model credentials. Hold successful responses
      // until after cancellation or a manual correction in the dialog.
      globalThis.fetch = async (url, params) => {
        const body = JSON.parse(params.body)
        calls.requests.push(JSON.parse(body.messages[1].content))
        if (calls.requests.length === 1)
          return Response.json({ choices: [{ message: { content: 'private response' } }] })
        await new Promise((resolve) => {
          globalThis.releaseTranslation = resolve
        })
        const translations = [
          { index: 1, text: '海へ行こう。' },
          { index: 0, text: 'ここから出発します。' },
        ]
        return Response.json({ choices: [{ message: { content: JSON.stringify({ translations }) } }] })
      }
    },
    { video: resolve('samples/ai_talk_en.mp4'), subtitles, output },
  )

  const calls = () => app.evaluate(() => globalThis.translationCalls)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().press('Enter')
  const field = (n) => page.getByLabel('第 ' + n + ' 句译文')
  const start = () => click('翻译缺失字幕')
  await click('导入素材')
  await page.locator('.asset').first().waitFor()
  await click('逐字稿')
  await click('导入 SRT / VTT')
  await page.locator('.line').nth(2).waitFor()
  await click('双语字幕')
  await field(1).fill('Proofread')
  await page.getByLabel('目标语言').selectOption('ja')
  assert.equal(await field(1).inputValue(), '')
  await field(1).fill('校对済み。')
  await start()
  await page.getByText(/未发送字幕/).waitFor()
  const { prompts, requests } = await calls()
  assert.equal(requests.length, 0)
  assert.equal(prompts[0].defaultId, 0)
  assert.match(prompts[0].detail, /2 句.+example\.invalid.+日语/)
  await start()
  await page.getByRole('alert').filter({ hasText: '不匹配' }).waitFor()
  assert.equal(await field(2).inputValue(), '')
  await start()
  await page.getByText(/正在翻译为日语/).waitFor()
  await click('取消翻译')
  await app.evaluate(() => globalThis.releaseTranslation())
  await page.getByText(/已取消翻译，保留现有译文/).waitFor()
  assert.equal(await field(2).inputValue(), '')
  await start()
  await page.getByText(/正在翻译为日语/).waitFor()
  await field(2).fill('出発。')
  await app.evaluate(() => globalThis.releaseTranslation())
  await page.getByText(/日语草稿已生成/).waitFor()
  assert.deepEqual(
    (await calls()).requests,
    Array(3).fill({ target: 'ja', lines: ['从这里出发。', '去海边。'] }),
  )
  assert.equal(await field(1).inputValue(), '校对済み。')
  assert.equal(await field(2).inputValue(), '出発。')
  assert.equal(await field(3).inputValue(), '海へ行こう。')
  assert.ok(
    await page
      .locator('.bilingual')
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 && el.querySelector('.translation-rows').clientHeight > 100,
      ),
  )
  if (process.env.CUTFLOW_TRANSLATION_SCREENSHOT)
    await page.screenshot({ path: process.env.CUTFLOW_TRANSLATION_SCREENSHOT, scale: 'css' })
  await click('应用字幕')
  await click('导出成片 SRT')
  await page.getByText('已导出成片字幕').waitFor()
  assert.match(await readFile(output, 'utf8'), /从这里出发。\n出発。/)
  await click('双语字幕')
  await page.getByLabel('目标语言').selectOption('en')
  assert.equal(await field(1).inputValue(), 'Proofread')
  await click('导出译文 SRT')
  await page.getByText(/已导出英语 SRT/).waitFor()
  const english = await readFile(output, 'utf8')
  assert.match(english, /Proofread/)
  assert.doesNotMatch(english, /出発|海边|从这里/)
  await page.getByLabel('字幕排版', { exact: true }).selectOption('source')
  await click('应用字幕')
  await click('双语字幕')
  await page.getByLabel('目标语言').selectOption('ja')
  assert.equal(await field(2).inputValue(), '出発。')
  await click('取消')
  assert.deepEqual(errors, [])
  console.log(
    'Translation consent, privacy, invalid replies, cancellation, corrections and SRT export passed',
  )
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
