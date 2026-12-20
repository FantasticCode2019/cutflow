import assert from 'node:assert/strict'
import { test } from 'node:test'
import { files, releaseVersion, verifyAssets } from '../scripts/release.mjs'
import { compareRelease } from '../src/core/updates'
import { installerFor } from '../src/desktop/installer'

const version = '1.2.3'
const lock = { version, packages: { '': { version } } }
const digest = 'sha256:' + 'a'.repeat(64)
const assets = files(version).map((name: string) => ({ name, size: 42, state: 'uploaded', digest }))
const release = { tag_name: 'v' + version, draft: false, prerelease: false, assets }

test('release checks the stable version in the source, both lockfile entries and ref', () => {
  for (const ref of ['refs/heads/main', 'refs/tags/v1.2.3'])
    assert.equal(releaseVersion({ version }, lock, ref), version)
  for (const ref of ['refs/heads/other', 'refs/tags/v1.2.2', 'refs/tags/1.2.3'])
    assert.throws(() => releaseVersion({ version }, lock, ref))
  for (const value of ['01.2.3', '1.2.3-rc.1', '1.2', '1.2.3+build']) {
    const pkg = { version: value }
    assert.throws(() => releaseVersion(pkg, { ...pkg, packages: { '': pkg } }, 'refs/heads/main'))
  }
  for (const bad of [
    { ...lock, version: '1.1.1' },
    { ...lock, packages: { '': { version: '1.1.1' } } },
  ])
    assert.throws(() => releaseVersion({ version }, bad, 'refs/heads/main'))
})

test('published installers and digest format match both desktop update clients', () => {
  verifyAssets(release, version)
  assert.equal(compareRelease('1.2.2', release).status, 'available')
  for (const [platform, arch] of [
    ['darwin', 'arm64'],
    ['win32', 'x64'],
  ])
    assert.equal(installerFor(release, version, platform, arch)?.sha256, 'a'.repeat(64))
  assert(assets.some((asset: { name: string }) => asset.name === 'Cutflow-CLI-Skill.zip'))
  assert(assets.some((asset: { name: string }) => asset.name === 'SHA256SUMS'))
})

test('release rejects partial, mismatched and corrupt GitHub assets', () => {
  const expected = Object.fromEntries(assets.map((a: { name: string }) => [a.name, a]))
  verifyAssets(release, version, expected)
  for (const bad of [
    { ...release, prerelease: true },
    { ...release, tag_name: 'v1.2.4' },
    { ...release, assets: assets.slice(1) },
    { ...release, assets: [...assets, assets[0]] },
  ])
    assert.throws(() => verifyAssets(bad, version, expected))
  for (const edits of [{ size: 0 }, { size: 1 }, { state: 'new' }, { digest: 'sha256:' + 'b'.repeat(64) }]) {
    const changed = [{ ...assets[0], ...edits }, ...assets.slice(1)]
    assert.throws(() => verifyAssets({ ...release, assets: changed }, version, expected))
  }
})
