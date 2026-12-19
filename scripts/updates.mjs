import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
  const suffix = process.platform === 'darwin' ? 'macOS-arm64.dmg' : 'Windows-x64.exe'
  const name = 'Cutflow-999.1.0-' + suffix
  const path = join(profile, name)
  const data = 'mock installer for checksum test'
  const asset = {
    name,
    size: data.length,
    state: 'uploaded',
    digest: 'sha256:' + createHash('sha256').update(data).digest('hex'),
    browser_download_url: 'https://example.invalid/malicious',
  }
  const version = await app.evaluate(
    ({ app, shell, dialog }, { path, asset }) => {
      const calls = { requests: [], links: [] }
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      shell.showItemInFolder = (file) => calls.links.push(file)
      shell.openPath = async () => {
        calls.links.push('unexpected automatic launch')
        return ''
      }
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
          assets: [asset],
          html_url: 'https://example.invalid/',
        })
      }
      shell.openExternal = async (url) => {
        calls.links.push(url)
      }
      return app.getVersion()
    },
    { path, asset },
  )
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
  await assert.rejects(
    page.evaluate(() => window.cutflow.downloadInstaller('999.1.0/other')),
    /重新检查更新/,
  )
  await click('浏览器下载')
  await writeFile(path, '?'.repeat(data.length))
  await click('校验安装包')
  await panel.getByText(/文件与正式版不符/).waitFor()
  await writeFile(path, data)
  await click('校验安装包')
  await panel.getByText(/SHA-256 一致/).waitFor()
  await click('查看正式版')
  await click('关闭')
  await panel.waitFor({ state: 'detached' })
  assert.deepEqual(await calls(), {
    requests,
    links: [
      'https://github.com/FantasticCode2019/cutflow/releases/download/v999.1.0/' + name,
      path,
      'https://github.com/FantasticCode2019/cutflow/releases',
    ],
  })
  assert.deepEqual(errors, [])
  console.log('Offline Help, explicit update checks, retries and fixed release link passed')
} finally {
  if (app) await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
