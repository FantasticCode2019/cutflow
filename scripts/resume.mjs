import { _electron as electron } from 'playwright-core'
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const dir = await mkdtemp(join(tmpdir(), 'cutflow-resume-'))
const profile = join(dir, 'profile')
const file = join(dir, '助手.cutflow')
const paused = join(dir, '暂停.cutflow')
const cache = join(profile, 'transcripts-v1')
const executablePath = process.env.CUTFLOW_APP
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^CUTFLOW_(ASR|WHISPER|LLM)_/.test(key)) delete env[key]
let app, page
const errors = []
async function launch() {
  app = await electron.launch({
    executablePath,
    args: ['--user-data-dir=' + profile, ...(executablePath ? [] : [resolve('.')])],
    env,
    timeout: 30000,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ dialog }, paused) => {
    dialog.showOpenDialog = async () => ({ filePaths: [paused] })
    dialog.showMessageBox = async () => ({ response: 0 })
    dialog.showMessageBoxSync = () => 1
  }, paused)
  await page.evaluate(() => {
    window.confirm = (message) => message.startsWith('清理本机所有工程的转录和静音分析缓存')
    window.observedProgress = []
    window.cutflow.onTranscript((msg) => window.observedProgress.push(msg))
  })
}
async function quit() {
  if (!app) return
  const closed = app.waitForEvent('close', { timeout: 15000 })
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await closed
  app = undefined
}
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const click = (name) => button(name).click()
async function save(target = file) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ filePath })
  }, target)
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  return JSON.parse(await readFile(target, 'utf8'))
}
const resume = async () => {
  await click('继续')
  await page.locator('.task.applied').first().waitFor({ timeout: 120000 })
  await page
    .getByText(/已生成 \d+ 条字幕/)
    .first()
    .waitFor()
}
try {
  await launch()
  await click('试用口播样例')
  await page.getByLabel('识别语言').selectOption('en')
  // Pause as soon as the busy control is mounted, independent of CPU speed.
  await page.evaluate(() => {
    const assistant = document.querySelector('.assistant')
    const observer = new MutationObserver(() => {
      const stop = [...assistant.querySelectorAll('button')].find((b) => b.textContent.trim() === '暂停')
      if (stop) {
        observer.disconnect()
        stop.click()
      }
    })
    observer.observe(assistant, { childList: true, subtree: true })
  })
  await click('识别字幕')
  await page.getByText('已暂停 · 转录', { exact: true }).waitFor()
  await page.getByText('已自动保存', { exact: true }).waitFor()
  await quit()
  await launch()
  await page.locator('.recent-open').first().click()
  await page.getByText('已暂停 · 转录', { exact: true }).waitFor()
  assert.equal(await page.locator('.task').count(), 0)
  const initial = await save()
  assert.deepEqual(initial.assistant.task, { kind: 'script', language: 'en' })
  assert.ok(!initial.transcript)
  await copyFile(file, paused)
  await resume()
  const finished = await save()
  assert.equal(finished.assistant.task, undefined)
  assert.ok(finished.transcript.length >= 1)
  assert.ok((await readdir(cache)).some((name) => name.startsWith('cutflow-whisper-')))
  await page.locator('.backup-status').waitFor({ state: 'hidden' })
  await quit()

  await launch()
  await click('打开工程 ⌘/Ctrl O')
  await page.getByText('已暂停 · 转录', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.observedProgress), [])
  await resume()
  const events = await page.evaluate(() => window.observedProgress)
  assert.ok(
    events.some((e) => e.includes('复用本机转录缓存')),
    events.join(' / '),
  )
  // Resuming a copy must save back to that copy. The original belongs to a different open session.
  const restored = await save(paused)
  const timings = (doc) => doc.transcript.map(({ text, start, end }) => ({ text, start, end }))
  assert.deepEqual(timings(restored), timings(finished))
  await click('快捷键与帮助')
  await click('清理分析缓存')
  await page.getByText('已清理本机分析缓存', { exact: true }).waitFor()
  assert.ok(!(await readdir(cache)).some((name) => name.startsWith('cutflow-')))
  await click('知道了')
  assert.equal(await page.locator('.task.applied').count(), restored.transcript.length)

  // A previously queued fade loses its only join when the pause is restored.
  const plan = {
    ...initial,
    assistant: { turns: [{ id: 'plan', prompt: '智能转场', reply: '已生成过黑转场', ids: ['fade'] }] },
    operations: [
      { id: 'gap', kind: 'cut', batchId: 'silence', start: 3, end: 4, status: 'applied', prompt: '删除静音' },
      {
        id: 'fade',
        kind: 'fade',
        start: 2.8,
        end: 4.2,
        status: 'pending',
        prompt: '智能转场',
        autoPlan: { id: 'plan', kind: 'fade' },
      },
      { id: 'manual', kind: 'volume', start: 0, end: 2, value: 0.72, status: 'applied' },
    ],
  }
  await writeFile(paused, JSON.stringify(plan))
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('#task-fade.pending').waitFor()
  const input = page.locator('.composer textarea')
  await input.fill('恢复第一处静音')
  await input.press('Enter')
  await page.locator('#task-gap.disabled').waitFor()
  await click('继续')
  const review = page.locator('dialog:has(.plan-review)')
  await review.getByText('跳过 1', { exact: true }).waitFor()
  await review.locator('.plan-events button').first().click()
  await click('返回编辑')
  await page.locator('#task-fade.pending').waitFor()
  await click('继续')
  await click('确认并继续')
  await page.locator('#task-fade.disabled').waitFor()
  const result = await save(paused)
  assert.deepEqual(
    result.operations.map((o) => o.status),
    ['disabled', 'disabled', 'applied'],
  )
  assert.equal(result.operations[2].value, 0.72)

  // Neither dismissing a file picker nor rejecting an impossible budget should
  // discard a paused brief or the instructions that amended it.
  const task = { kind: 'brief', prompt: '剪辑成 1 秒的精华，加字幕，加转场' }
  await writeFile(paused, JSON.stringify({ ...initial, assistant: { turns: [], task } }))
  await click('打开工程 ⌘/Ctrl O')
  const waiting = page.getByText('已暂停 · 粗剪', { exact: true })
  await waiting.waitFor()
  await input.fill('不需要转场了')
  await input.press('Enter')
  await page.getByText(/后续粗剪已取消转场/).waitFor()
  const srt = join(dir, '长句.srt')
  await writeFile(srt, '1\n00:00:00,200 --> 00:00:03,500\n这句话需要三秒以上才能说完。\n')
  await app.evaluate(({ dialog }, srt) => {
    const choices = [[], [srt]]
    dialog.showOpenDialog = async () => ({ filePaths: choices.shift() })
  }, srt)
  await click('逐字稿')
  const picker = page.getByTitle('导入 SRT / VTT', { exact: true }).first()
  await picker.click()
  await waiting.waitFor()
  await picker.click()
  await page
    .getByText(/已生成 1 条字幕/)
    .first()
    .waitFor()
  await waiting.waitFor()
  await click('继续')
  await page.getByText(/没有适合 1 秒预算/).waitFor()
  await waiting.waitFor()
  const rejected = await save(paused)
  assert.deepEqual(rejected.assistant.task, { ...task, omitTransitions: true })
  assert.equal(rejected.transcript.length, 1)
  assert.deepEqual(errors, [])
  console.log(
    'Interrupted analysis, draft recovery, file resume, cross-process Whisper reuse, cache clear and replanning passed',
  )
} finally {
  await quit()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
