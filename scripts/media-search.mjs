// Isolate both the analysis cache and the provider. No remote requests.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'

const executablePath = process.env.CUTFLOW_APP
const cli = process.env.CUTFLOW_CLI
const dir = await mkdtemp(join(tmpdir(), 'cutflow-检索-'))
const profile = join(dir, 'profile')
const file = join(dir, '原始素材.cutflow'),
  copy = join(dir, '选片.cutflow')
const prefix = process.env.CUTFLOW_SEARCH_SHOT
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CUTFLOW_')))
const errors = []
let app, page
const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
const shot = async (name) => {
  if (prefix) await page.screenshot({ path: prefix + '-' + name + '.png', scale: 'css' })
}
const calls = () => app.evaluate(() => globalThis.calls)
const allow = (value) =>
  app.evaluate((_, value) => {
    globalThis.accept = value
  }, value)
const find = (query) =>
  JSON.parse(
    execFileSync(
      cli ? resolve(cli) : process.execPath,
      [
        ...(cli ? [] : [resolve('dist/cli.cjs')]),
        'creative',
        file,
        'find',
        '--params',
        JSON.stringify({ query }),
        '--json',
      ],
      {
        env: { ...env, CUTFLOW_ANALYSIS_DIR: join(profile, 'transcripts-v1') },
        encoding: 'utf8',
        timeout: 30000,
      },
    ),
  ).result
try {
  const media = ['海边日落.mp4', '雨夜街头.mp4', '早安访谈.mp4'].map((n, i) => ({
    path: join(dir, n),
    id: 'v' + i,
  }))
  for (const [i, name] of ['veo_sea', 'veo_rain', 'ai_talk_en'].entries())
    await copyFile(resolve('samples/' + name + '.mp4'), media[i].path)
  const doc = {
    version: 1,
    revision: 0,
    ratio: '16:9',
    name: '城市与海',
    assets: media,
    sequence: ['v0', 'v1'],
    operations: [],
    transcript: [
      { id: 'a', start: 0.6, end: 3.8, text: '傍晚的海风吹过沙滩。', speaker: '旁白' },
      { id: 'b', start: 4, end: 7, text: '远处的小船正慢慢靠岸。', speaker: '旁白' },
      { id: 'c', start: 8, end: 11.5, text: '城市的傍晚，下起了一场雨。', speaker: '旁白' },
      { id: 'd', start: 12, end: 14.5, text: '霓虹灯照亮了回家的路。', speaker: '旁白' },
    ],
  }
  const original = JSON.stringify(doc)
  await writeFile(file, original)
  app = await electron.launch({
    executablePath,
    args: ['--mute-audio', '--user-data-dir=' + profile, ...(executablePath ? [] : [resolve('.')])],
    env: {
      ...env,
      CUTFLOW_LLM_MODE: 'remote',
      CUTFLOW_LLM_URL: 'https://vision.invalid/v1',
      CUTFLOW_LLM_MODEL: 'fixture',
      CUTFLOW_LLM_KEY: 'fixture',
      CUTFLOW_ASR_MODE: 'remote',
      CUTFLOW_ASR_URL: 'https://speech.invalid/v1',
      CUTFLOW_ASR_MODEL: 'fixture',
      CUTFLOW_ASR_KEY: 'fixture',
    },
  })
  page = await app.firstWindow()
  await app.evaluate(
    ({ dialog, BrowserWindow }, { file, copy, show }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1280, 800)
      win.webContents.setBackgroundThrottling(false)
      if (!show) win.hide()
      win.webContents.on('will-prevent-unload', (e) => e.preventDefault())
      dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
      dialog.showSaveDialog = async () => ({ filePath: copy, canceled: false })
      dialog.showMessageBoxSync = () => 1
      globalThis.accept = false
      globalThis.calls = []
      dialog.showMessageBox = async (_, opts) => {
        if (!opts.buttons?.some((v) => v.includes('发送'))) return { response: 1 }
        globalThis.calls.push('confirm')
        return { response: globalThis.accept ? 1 : 0 }
      }
      globalThis.fetch = async (url, req) => {
        if (!globalThis.accept) throw Error('unapproved call')
        if (new URL(url).hostname === 'speech.invalid') {
          globalThis.calls.push('speech')
          return Response.json({
            segments: [{ start: 3, end: 7.61, text: 'Well, good morning.', speaker: 'Host' }],
          })
        }
        if (
          new URL(url).hostname !== 'vision.invalid' ||
          req.body.includes('海边日落.mp4') ||
          req.body.includes('海风吹过')
        )
          throw Error('unexpected model data')
        const content = JSON.parse(req.body).messages[1].content
        const input = JSON.parse(content[0].text)
        globalThis.calls.push('shot')
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  descriptions: input.frames.map(({ id }) => ({ id, text: '夕阳下的海面与小船' })),
                }),
              },
            },
          ],
        })
      }
    },
    { file, copy, show: !!prefix },
  )
  page.setDefaultTimeout(14000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route(/^https?:/, (route) => {
    errors.push('unexpected network')
    return route.abort()
  })
  await click('打开工程 ⌘/Ctrl O')
  await page.locator('.clip').nth(1).waitFor()
  const query = page.getByLabel('搜索镜头和台词')
  const results = page.locator('.find-hit')
  const viewer = page.getByLabel('搜索结果原片')
  await page.locator('.media-search-entry').click()
  await query.fill('傍晚')
  await results.nth(1).waitFor()
  await results.nth(1).click()
  await page.waitForFunction(() => document.querySelector('.source-picture video')?.readyState >= 2)
  await shot('main')
  await click('播放原片')
  await page.waitForFunction(() => document.querySelector('.source-picture video').currentTime > 0.7)
  await click('暂停原片')
  assert.equal(await viewer.evaluate((v) => v.muted), false)
  await click('静音原声')
  assert.equal(await viewer.evaluate((v) => v.muted), true)
  await click('设入点')
  await click('还原命中范围')
  await click('索引管理')
  const assets = page.locator('.coverage-asset')
  await assets.first().click()
  assert.deepEqual(await calls(), [])
  await click('索引镜头')
  await page.locator('.find-notice[role=alert]').waitFor()
  assert.deepEqual(await calls(), ['confirm'])
  await allow(true)
  await click('索引镜头')
  await page.getByText('已更新镜头索引', { exact: true }).waitFor()
  await assets.nth(2).click()
  await allow(false)
  await click('索引台词')
  await page.locator('.find-notice[role=alert]').waitFor()
  assert(!(await calls()).includes('speech'))
  await allow(true)
  await click('索引台词')
  await page.getByText('已更新台词索引', { exact: true }).waitFor()
  await allow(false)
  const requests = await calls()
  assert(requests.includes('shot') && requests.includes('speech'))
  await shot('coverage')
  await click('查看搜索结果')
  const phrase = '讲到海风时展示小船'
  await query.fill(phrase)
  await results.first().filter({ hasText: '小船' }).waitFor()
  assert.match(await results.first().innerText(), /海风/)
  assert.ok(find(phrase).hits.length > 0)
  const speech = find('good morning')
  assert.deepEqual(
    speech.hits.map((h) => [h.ref, h.start, h.end]),
    [['@3', 3, 7.61]],
  )
  await query.fill('good morning')
  await results.first().filter({ hasText: 'morning' }).click()
  assert.equal(await viewer.evaluate((v) => v.muted), true)
  assert.equal(await results.first().locator('mark').count(), 2)
  await click('选择第 1 条')
  await query.fill('傍晚')
  await results.nth(1).waitFor()
  await click('选择第 2 条')
  await click('已选 2')
  await click('下移')
  assert.match(await results.first().innerText(), /雨夜/)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1060, 675))
  await page.waitForFunction(() => innerWidth <= 1060)
  await shot('batch')
  assert.ok(
    await page
      .locator('dialog[open]')
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
  )
  await click('追加到主轨 · 2')
  await page.locator('.clip').nth(3).waitFor()
  await click('撤销 ⌘/Ctrl Z')
  await page.locator('.clip').nth(2).waitFor({ state: 'detached' })
  await click('重做 ⌘/Ctrl ⇧ Z')
  await page.locator('.clip').nth(3).waitFor()
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(copy, 'utf8'))
  assert.equal(saved.transcript.length, 4)
  assert.deepEqual(saved.ranges.slice(-2), [
    { in: 0.5, out: 4 },
    { in: 3, out: 7.61 },
  ])
  assert.equal(await readFile(file, 'utf8'), original)
  await page.getByLabel('搜索素材', { exact: true }).fill('00:04 good')
  await page.getByLabel('搜索素材', { exact: true }).press('Enter')
  await results.first().filter({ hasText: 'morning' }).click()
  await click('插入播放头')
  await page.locator('.clip').nth(4).waitFor()
  assert.deepEqual(await calls(), requests)
  assert.deepEqual(errors, [])
  console.log(
    'Cross-media search passed · original time, preview, consent, cache, CLI, trim, reorder, insert, undo and save',
  )
} catch (e) {
  console.error(
    errors,
    await page
      ?.locator('body')
      .innerText()
      .then((s) => s.slice(-600))
      .catch(() => null),
  )
  await shot('error').catch(() => {})
  throw e
} finally {
  try {
    await app?.close()
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}
