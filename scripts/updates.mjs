import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const profile = await mkdtemp(join(tmpdir(), 'cutflow-updates-'))
const executablePath = process.env.CUTFLOW_APP
let app
try {
  app = await electron.launch({
    executablePath,
    args: ['--disable-gpu', '--user-data-dir=' + profile, ...(executablePath ? [] : [resolve('.')])],
    timeout: 30000,
  })
  // Exercise the real renderer, preload and IPC handlers without contacting
  // GitHub or launching the user's web browser.
  const version = await app.evaluate(({ app, shell }) => {
    const calls = { requests: [], links: [] }
    globalThis.updateCalls = calls
    const firstCheck = new Promise((resolve) => {
      globalThis.finishOfflineCheck = resolve
    })
    globalThis.fetch = async (url) => {
      calls.requests.push(String(url))
      if (calls.requests.length === 1) {
        await firstCheck
        throw Error('offline')
      }
      if (calls.requests.length === 2) return new Response(null, { status: 404 })
      return Response.json({
        tag_name: 'v999.1.0',
        draft: false,
        prerelease: false,
        html_url: 'https://example.invalid/',
      })
    }
    shell.openExternal = async (url) => {
      calls.links.push(url)
    }
    return app.getVersion()
  })
  const calls = () => app.evaluate(() => globalThis.updateCalls)
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(/^https?:/, (route) => {
    errors.push(route.request().url())
    return route.abort()
  })
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const panel = page.getByRole('region', { name: '版本与更新' })
  const openHelp = async () => {
    await click('快捷键与帮助')
    await panel.getByText('Cutflow ' + version, { exact: true }).waitFor()
  }
  await openHelp()
  await click('关闭')
  await panel.waitFor({ state: 'detached' })
  await openHelp()
  assert.deepEqual(await calls(), { requests: [], links: [] })

  await click('检查更新')
  const pending = panel.getByRole('button', { name: '检查中…' })
  await pending.waitFor()
  assert.ok(await pending.isDisabled())
  await app.evaluate(() => globalThis.finishOfflineCheck())
  await panel.getByRole('status').filter({ hasText: '无法连接 GitHub' }).waitFor()
  for (const message of ['暂未找到公开正式版', '发现新版本 999.1.0']) {
    await click('检查更新')
    await panel.getByRole('status').filter({ hasText: message }).waitFor()
  }
  const requests = Array(3).fill('https://api.github.com/repos/FantasticCode2019/cutflow/releases/latest')
  assert.deepEqual(await calls(), { requests, links: [] })
  await click('查看正式版')
  await click('关闭')
  await panel.waitFor({ state: 'detached' })
  assert.deepEqual(await calls(), {
    requests,
    links: ['https://github.com/FantasticCode2019/cutflow/releases'],
  })
  assert.deepEqual(errors, [])
  console.log('Offline Help, explicit update checks, retries and fixed release link passed')
} finally {
  if (app) await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
