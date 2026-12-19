import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const executablePath = process.env.CUTFLOW_APP
const ffmpeg = (args, input) =>
  execFileSync(process.env.CUTFLOW_FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', ...args], { input })
const dir = await mkdtemp(join(tmpdir(), 'cutflow-layer-playback-'))

// Color only the center of the source. The primary image is black under all
// four inset centers, so a missing mirror would fail even for a matching clock.
function source(id, colors) {
  const path = join(dir, id + '.mp4')
  const boxes = colors.map(
    ([start, end, color]) =>
      `drawbox=x=110:y=60:w=100:h=60:c=${color}:t=fill:enable='gte(t,${start})*lt(t,${end})'`,
  )
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    ['color=black:s=320x180:r=30:d=8', ...boxes].join(','),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '30',
    path,
  ])
  return { id, path }
}

function shot(track, assetId, start, end, mediaOffset = 0) {
  return {
    id: 'shot-' + track + '-' + start,
    kind: 'overlay',
    status: 'applied',
    assetId,
    start,
    end,
    mediaOffset,
    layer: { track, x: track % 2 ? 25 : 75, y: track < 3 ? 25 : 75, scale: 32, rotation: 0, opacity: 100 },
  }
}

// Use the rendered screen rather than reading back cross-origin canvases.
// Sample primary, top left, top right, bottom left and bottom right, in order.
function colors(png) {
  const rgb = ffmpeg(
    [
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-vf',
      'scale=160:90:flags=neighbor',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    png,
  )
  assert.equal(rgb.length, 160 * 90 * 3)
  return [
    [80, 45],
    [40, 22],
    [120, 22],
    [40, 67],
    [120, 67],
  ]
    .map(([x, y]) => {
      const i = (160 * y + x) * 3
      const bits = (rgb[i] > 130 ? 4 : 0) + (rgb[i + 1] > 130 ? 2 : 0) + (rgb[i + 2] > 130 ? 1 : 0)
      return ['black', 'blue', 'green', 'cyan', 'red', 'magenta', 'yellow', 'white'][bits]
    })
    .join(' ')
}

let app
try {
  const path = join(dir, '叠加画面.cutflow')
  const assets = [
    source('a', [
      [0, 2, 'red'],
      [2, 4, 'blue'],
      [4, 8, 'yellow'],
    ]),
    source('b', [
      [0, 4, 'lime'],
      [4, 8, 'magenta'],
    ]),
  ]
  const operations = [
    shot(1, 'a', 0, 4),
    shot(2, 'a', 0, 4),
    shot(3, 'a', 0, 4, 2),
    shot(4, 'b', 0, 4),
    shot(1, 'b', 4, 8),
    shot(2, 'b', 4, 8),
    shot(1, 'b', 8, 16),
    shot(2, 'b', 8, 16),
    shot(4, 'a', 6, 7),
    shot(4, 'b', 14, 16, 6),
  ]
  await writeFile(
    path,
    JSON.stringify({
      version: 4,
      revision: 1,
      name: 'Layer playback',
      ratio: '16:9',
      assets,
      sequence: ['a', 'b'],
      operations,
    }),
  )
  app = await electron.launch({
    executablePath,
    args: [
      '--mute-audio',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(executablePath ? [] : [resolve('.')]),
    ],
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ dialog, BrowserWindow }, file) => {
    BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false)
    dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
    dialog.showMessageBoxSync = () => 1
  }, path)

  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const ruler = page.locator('.ruler')
  const screen = page.locator('.screen')
  async function seek(time, dragFrom) {
    const { x, y, width } = await ruler.boundingBox()
    const local = (width * time) / 16
    if (dragFrom === undefined) {
      await ruler.click({ position: { x: local, y: 8 }, modifiers: ['Alt'] })
    } else {
      await page.keyboard.down('Alt')
      try {
        await page.mouse.move(x + (width * dragFrom) / 16, y + 8)
        await page.mouse.down()
        await page.mouse.move(x + local, y + 8, { steps: 8 })
        await page.mouse.up()
      } finally {
        await page.keyboard.up('Alt')
      }
    }
    await page.waitForFunction(
      (t) =>
        [...document.querySelectorAll('.screen > video')].some(
          (v) =>
            v.style.visibility === 'visible' &&
            !v.seeking &&
            v.readyState >= 2 &&
            Math.abs(v.currentTime - t) < 0.08,
        ),
      time % 8,
    )
  }
  async function expectFrame(expected, shared, independent) {
    // The DOM clock can settle before the next compositor frame.
    const until = Date.now() + 3000
    let actual
    do {
      actual = colors(await screen.screenshot({ scale: 'css' }))
    } while (actual !== expected && Date.now() < until)
    assert.equal(actual, expected)
    const tracks = await screen.evaluate((root) => {
      const ids = (selector) =>
        [...root.querySelectorAll(selector)].map((el) => Number(el.closest('.preview-layer').dataset.track))
      return {
        shared: ids('.preview-layer:not([hidden]) canvas:not([hidden])'),
        independent: ids('.preview-layer:not([hidden]) video[src]'),
      }
    })
    assert.deepEqual(tracks, { shared, independent })
  }

  const open = async () => {
    await click('打开工程 ⌘/Ctrl O')
    await page.locator('.layer-block').nth(9).waitFor({ state: 'attached' })
  }
  await open()
  await seek(0.7)
  await expectFrame('red red red blue green', [1, 2], [3, 4])
  // Scrub across a color boundary and check every layer at pointer release.
  await seek(2.6, 0.7)
  await expectFrame('blue blue blue yellow green', [1, 2], [3, 4])
  // B has a different clock than the main track. Its two insets share one owner.
  await seek(5.1)
  await expectFrame('yellow green green black black', [2], [1])
  // Both positions are inside gaps on track four. Its next shot changes
  // from an independent video to a mirror, so discard the preload immediately.
  const preload = screen.locator('.preview-layer[data-track="4"] video[src]')
  await preload.waitFor({ state: 'attached' })
  await seek(11.5)
  await expectFrame('green green green black black', [1, 2], [])
  await preload.waitFor({ state: 'detached' })
  await click('播放 Space')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.screen > video')].some(
      (v) => v.style.visibility === 'visible' && !v.paused && v.currentTime > 4.2,
    ),
  )
  await expectFrame('magenta magenta magenta black black', [1, 2], [])
  await click('暂停 Space')
  await seek(0.7)
  await expectFrame('red red red blue green', [1, 2], [3, 4])

  await click('新建工程')
  await page.locator('.preview-layer').first().waitFor({ state: 'detached' })
  await page.waitForFunction(() => !document.querySelector('.screen video[src]'))
  await open()
  await seek(13)
  await expectFrame('magenta magenta magenta black black', [1, 2], [])
  // A lost drawing context must release its subscription and restore a
  // real muted decoder for just that layer, even with playback paused.
  await page.locator('.preview-layer[data-track="1"] canvas').dispatchEvent('contextlost')
  await page.waitForFunction(
    () => document.querySelector('.preview-layer[data-track="1"] video[src]')?.readyState >= 2,
  )
  await seek(9.5)
  await expectFrame('green green green black black', [2], [1])
  assert.deepEqual(errors, [])
  console.log('Layer clocks, drag seeks, composed pixels, live playback, reset and decoder fallback passed')
} finally {
  if (app) await app.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
