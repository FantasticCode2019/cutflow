import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installerFor, verifyInstaller } from '../src/desktop/installer'
import { checkUpdate } from '../src/desktop/updates'

const bytes = Buffer.from('test bytes only')
const digest = createHash('sha256').update(bytes).digest('hex')
const asset = {
  name: 'Cutflow-0.13.0-macOS-arm64.dmg',
  size: bytes.length,
  digest: 'sha256:' + digest,
  state: 'uploaded',
  browser_download_url: 'https://example.invalid/',
}
const win = { ...asset, name: 'Cutflow-0.13.0-Windows-x64.exe' }
const release = { tag_name: 'v0.13.0', draft: false, prerelease: false, assets: [asset, win] }

test('offer only matching official installer names, platform, version, published state and digest', async () => {
  const mac = installerFor(release, '0.13.0', 'darwin', 'arm64')
  assert.deepEqual(mac, { name: asset.name, sha256: digest, size: bytes.length })
  assert.equal(installerFor(release, '0.13.0', 'win32', 'x64')?.name, win.name)
  for (const [platform, arch] of [
    ['linux', 'x64'],
    ['win32', 'arm64'],
    ['darwin', 'x64'],
  ])
    assert.equal(installerFor(release, '0.13.0', platform, arch), undefined)
  for (const assets of [
    [asset, asset],
    [win],
    [{ ...asset, size: 0 }],
    [{ ...asset, size: 2 ** 40 }],
    [{ ...asset, state: 'open' }],
    [{ ...asset, digest: 'md5:' + digest }],
    [{ ...asset, name: '../' + asset.name }],
  ]) {
    assert.equal(installerFor({ ...release, assets }, '0.13.0', 'darwin', 'arm64'), undefined)
  }
  assert.equal(
    installerFor({ ...release, tag_name: 'v0.13.0/../../example' }, '0.13.0', 'darwin', 'arm64'),
    undefined,
  )
  const check = (v: string) => checkUpdate(v, async () => Response.json(release))
  assert.deepEqual(await check('0.13.0'), { status: 'current', latest: '0.13.0' })
  assert.deepEqual(await check('0.14.0'), { status: 'ahead', latest: '0.13.0' })
  const available = await check('0.12.0')
  const match = installerFor(release, '0.13.0')
  assert.deepEqual(available, {
    status: 'available',
    latest: '0.13.0',
    ...(match ? { installer: match } : {}),
  })
})
test('verify chosen file by size and SHA-256 without executing, modifying or following links', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cutflow-installer-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, '名称 (1).dmg')
  const info = installerFor(release, '0.13.0', 'darwin', 'arm64')!
  await writeFile(file, bytes)
  const signal = AbortSignal.timeout(3000)
  assert.equal(await verifyInstaller(file, info, signal), true)
  assert.equal(await verifyInstaller(file, { ...info, size: 1 }, signal), false)
  assert.equal(await verifyInstaller(file, { ...info, name: win.name }, signal), false)
  await writeFile(file, Buffer.alloc(bytes.length))
  assert.equal(await verifyInstaller(file, info, signal), false)
  await assert.rejects(verifyInstaller(file, info, AbortSignal.abort()), { name: 'AbortError' })
  if (process.platform !== 'win32') {
    const link = join(dir, 'link.dmg')
    await writeFile(file, bytes)
    await symlink(file, link)
    assert.equal(await verifyInstaller(link, info, signal), false)
  }
})
