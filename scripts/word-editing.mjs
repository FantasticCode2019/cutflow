import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-word-'))
const executablePath = process.env.CUTFLOW_APP
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^CUTFLOW_(ASR|WHISPER|LLM)_/.test(key)) delete env[key]
let app
try {
  const path = join(dir, '逐词剪辑.srt')
  app = await electron.launch({
    executablePath,
    env,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.setDefaultTimeout(30000)
  await app.evaluate(({ dialog, BrowserWindow }, output) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(1100, 750)
    win.webContents.setBackgroundThrottling(false)
    win.hide()
    dialog.showSaveDialog = async () => ({ filePath: output })
  }, path)
  await page.evaluate(() => {
    window.wordAuditions = 0
    // Auditions use detached audio elements.
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement && document.querySelector('.word-editor'))
        this.addEventListener('playing', () => window.wordAuditions++, { once: true })
      return play.call(this)
    }
  })
  const click = (name) => page.getByRole('button', { name, exact: true }).first().press('Enter')
  const exportSrt = async () => {
    await click('导出成片 SRT')
    await page.getByText('已导出成片字幕', { exact: true }).waitFor()
    const text = await readFile(path, 'utf8')
    await click('关闭提示')
    return text
  }
  await click('试用口播样例')
  await page.getByLabel('识别语言').selectOption('en')
  await click('识别字幕')
  await page.getByRole('button', { name: '字词精剪', exact: true }).first().waitFor({ timeout: 120000 })
  const source = await exportSrt()
  await click('字词精剪')
  const tokens = page.locator('.word-pills button')
  assert.ok((await tokens.count()) >= 2)
  const selected = tokens.nth(1)
  const word = await selected.innerText()
  await selected.click()
  await click('试听所选')
  await page.waitForFunction(() => window.wordAuditions > 0)
  await page.getByRole('button', { name: '试听所选', exact: true }).waitFor()
  await click('删除字词')
  await page.locator('.word-editor').waitFor({ state: 'hidden' })
  const clipped = await exportSrt()
  assert.ok(
    clipped.split(word).length < source.split(word).length,
    'Selected word should disappear from the linked SRT',
  )
  await click('撤销 ⌘/Ctrl Z')
  assert.equal(await exportSrt(), source)
  assert.deepEqual(errors, [])
  console.log('Whisper timing, selected-word audition, non-destructive cut, linked SRT and undo passed.')
} finally {
  if (app) {
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await closed
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
}
