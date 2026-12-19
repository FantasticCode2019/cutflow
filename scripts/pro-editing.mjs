// Exercise actual smooth playback with two independent local decoders,
// then verify a compact package and the reloaded project clock and locks.
import { _electron as electron } from 'playwright-core'
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const root = await mkdtemp(join(tmpdir(), 'cutflow-多轨代理-'))
let app
try {
  const initial = join(root, '素材.cutflow')
  const full = join(root, '完整.cutflow')
  const names = ['veo_sea', 'veo_rain', 'real_city']
  const sequence = ['veo_sea']
  await writeFile(
    initial,
    JSON.stringify({
      version: 3,
      revision: 1,
      name: '帧率验证',
      ratio: '16:9',
      assets: names.map((id) => ({ id, path: resolve('samples', id + '.mp4') })),
      sequence,
      operations: [
        {
          id: 'layer',
          kind: 'overlay',
          start: 0,
          end: 4,
          assetId: names[1],
          status: 'applied',
          layer: { track: 1, x: 50, y: 50, scale: 45, rotation: 0, opacity: 100 },
        },
      ],
      versions: [{ id: 'alternate', name: '旧方案', sequence: [names[2]], ratio: '16:9', operations: [] }],
    }),
  )
  const executablePath = process.env.CUTFLOW_APP
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(root, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await app.evaluate(
    ({ BrowserWindow, dialog }, { root, initial, full }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 800)
      dialog.showOpenDialog = async (_, options) => ({
        filePaths: [options.properties.includes('openDirectory') ? root : initial],
      })
      dialog.showSaveDialog = async () => ({ filePath: full })
      dialog.showMessageBoxSync = () => 1
    },
    { root, initial, full },
  )
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const quality = page.getByLabel('播放画质', { exact: true })
  const fps = page.getByLabel('工程帧率', { exact: true })
  const videoWidth = (width) =>
    page.waitForFunction((width) => {
      const main = [...document.querySelectorAll('.screen > video')].find(
        (v) => v.style.visibility === 'visible',
      )
      const layer = document.querySelector('.preview-layer:not([hidden]) video')
      return [main, layer].every((v) => v && v.readyState >= 2 && v.videoWidth === width)
    }, width)
  await click('打开工程 ⌘/Ctrl O')
  await videoWidth(1280)
  assert.equal(await quality.inputValue(), 'auto')
  await fps.selectOption('59.94')
  await click('下一帧 →')
  assert.equal(await page.locator('.times > span').first().textContent(), '00:00.02')
  await quality.selectOption('smooth')
  await page.getByText('流畅代理已就绪', { exact: true }).waitFor()
  await click('播放 Space')
  await videoWidth(640)
  await click('暂停 Space')
  await videoWidth(1280)
  await quality.selectOption('clear')
  await click('锁定视频轨')
  await click('保存工程 ⌘/Ctrl S')
  await page.getByText('已保存工程', { exact: true }).waitFor()
  const saved = JSON.parse(await readFile(full, 'utf8'))
  assert.deepEqual(saved.trackLocks, ['video'])
  assert.equal(saved.fps, 59.94)
  assert.equal(saved.version, 5)
  assert(!JSON.stringify(saved).includes('smooth-'))
  await click('导出')
  assert.equal(await page.locator('dialog').getByLabel('帧率').first().inputValue(), '59.94')
  await page.getByLabel('导出内容').selectOption('portable')
  const scope = page.getByLabel('打包范围')
  await scope.selectOption('variant:alternate')
  await page.getByText(/保留 1 \/ 3 份素材/).waitFor()
  await scope.selectOption('current')
  await page.getByText(/保留 2 \/ 3 份素材/).waitFor()
  await click('选择位置并导出')
  await page.getByText(/已导出至/).waitFor()
  const folder = (await readdir(root)).find((s) => s.startsWith('Cutflow-'))
  assert(folder)
  const compact = join(root, folder, 'project.cutflow')
  const doc = JSON.parse(await readFile(compact, 'utf8'))
  assert.equal(doc.assets.length, 2)
  assert.equal(doc.versions, undefined)
  assert.equal(doc.fps, 59.94)
  assert.deepEqual(doc.trackLocks, ['video'])
  await click('新建工程')
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ filePaths: [file] })
  }, compact)
  await click('打开工程 ⌘/Ctrl O')
  await videoWidth(1280)
  assert.equal(await fps.inputValue(), '59.94')
  // Inspect the restored state without dirtying the project during teardown.
  await page.getByRole('button', { name: '解锁视频轨', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Independent smooth proxies, paused clarity, 59.94 stepping, export defaults, compact package and restored locks passed',
  )
} finally {
  await app?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
