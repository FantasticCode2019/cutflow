// Runs on the Linux release coordinator. No npm install or installer execution
// in the only job with contents:write.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const env = process.env
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim()
const api = (path) => JSON.parse(gh('api', 'repos/' + env.GITHUB_REPOSITORY + '/' + path))

export function releaseVersion(pkg, lock, ref) {
  const version = pkg.version
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
  assert.equal(lock.version, version)
  assert.equal(lock.packages[''].version, version)
  assert(['refs/heads/main', 'refs/tags/v' + version].includes(ref), 'Mismatched release tag or branch')
  return version
}

export function files(version) {
  return [
    'Cutflow-' + version + '-macOS-arm64.dmg',
    'Cutflow-' + version + '-Windows-x64.exe',
    'Cutflow-CLI-Skill.zip',
    'SHA256SUMS',
  ]
}

export function verifyAssets(release, version, expected) {
  assert.equal(release.tag_name, 'v' + version)
  assert.equal(release.prerelease, false)
  for (const name of files(version)) {
    const matches = release.assets.filter((a) => a.name === name)
    assert.equal(matches.length, 1, 'Missing or duplicate asset: ' + name)
    const [asset] = matches
    assert.equal(asset.state, 'uploaded')
    assert(Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= 2 ** 31)
    assert.match(asset.digest, /^sha256:[a-f0-9]{64}$/)
    if (expected) {
      assert.equal(asset.size, expected[name].size, name)
      assert.equal(asset.digest, expected[name].digest, name)
    }
  }
}

async function checksums(version) {
  const expected = {}
  let sums = ''
  for (const name of files(version)) {
    const path = 'installers/' + name
    const size = statSync(path).size
    assert(size > 0 && size <= 2 ** 31, name)
    const hash = createHash('sha256')
    for await (const part of createReadStream(path)) hash.update(part)
    const hex = hash.digest('hex')
    expected[name] = { size, digest: 'sha256:' + hex }
    if (name === 'SHA256SUMS') assert.equal(readFileSync(path, 'utf8'), sums)
    else sums += hex + '  ' + name + '\n'
  }
  return expected
}

function notes(version) {
  const path = 'docs/releases/' + version + '.md'
  const intro = existsSync(path) ? readFileSync(path, 'utf8').trim() : 'Cutflow ' + version
  const signing =
    env.SIGNED === 'true'
      ? 'macOS 已通过 Developer ID 签名和公证，Windows 安装包已验证 Authenticode 签名。'
      : '**签名说明**  macOS 应用使用临时签名，未经过 Apple 公证。Windows 安装包未做发布者签名。系统可能提示无法验证开发者或阻止启动。'
  const base = 'https://github.com/' + env.GITHUB_REPOSITORY + '/blob/v' + version + '/'
  return [
    intro,
    '## 下载与安装',
    '- **Mac**  macOS 14 及以上的 Apple Silicon 设备，打开 DMG，将 Cutflow 拖到“应用程序”。\n' +
      '- **Windows x64**  运行 EXE 安装向导。\n' +
      '- **可选**  已安装客户端的 Mac 用户可以下载 [CLI Skill](' +
      base +
      'skills/README.md)。',
    signing,
    '安装前请核对 SHA256SUMS。Mac 可运行 `shasum -a 256 文件名`，Windows 可运行 `Get-FileHash 文件名 -Algorithm SHA256`。',
    '[功能与上手指南](' + base + 'README.md) · [运行时、源码和许可](' + base + 'docs/runtime.md)',
    '<!-- cutflow:' + env.GITHUB_SHA + ' -->',
  ].join('\n\n')
}

async function run(command) {
  const version = releaseVersion(json('package.json'), json('package-lock.json'), env.GITHUB_REF)
  const tag = 'v' + version
  const publish = command === 'publish' || env.MODE === 'publish'
  const repo = env.GITHUB_REPOSITORY
  const release = (...args) => gh('release', ...args, '--repo', repo)
  let existing
  if (publish) {
    // An automatically generated draft can be resumed. Never take over a
    // maintainer's draft, replace a public download, or move an existing tag.
    existing = api('releases?per_page=100').find((r) => r.tag_name === tag)
    const ref = api('git/matching-refs/tags/' + tag).find((r) => r.ref === 'refs/tags/' + tag)
    if (ref) assert.equal(api('commits/' + tag).sha, env.GITHUB_SHA, 'Tag points at another commit')
    else assert.equal(env.GITHUB_REF, 'refs/heads/main', 'Tag disappeared during release')
    if (existing) {
      assert.equal(existing.prerelease, false)
      if (existing.draft) {
        assert(existing.body?.includes('<!-- cutflow:' + env.GITHUB_SHA + ' -->'), 'Review existing draft')
        assert.equal(existing.target_commitish, env.GITHUB_SHA)
      } else {
        assert(ref, 'Published release is missing its tag')
        if (existing.assets.some((a) => files(version).includes(a.name))) {
          verifyAssets(existing, version)
          if (command === 'prepare') appendFileSync(env.GITHUB_OUTPUT, 'complete=true\n')
          console.log('Already published:', existing.html_url)
          return
        }
      }
    }
  }
  if (command === 'prepare') {
    const signed = env.MODE === 'signed' || env.SIGN_RELEASE === 'true'
    appendFileSync(
      env.GITHUB_OUTPUT,
      'version=' + version + '\nsigned=' + signed + '\npublish=' + publish + '\n',
    )
    return
  }
  assert.equal(command, 'publish')
  assert.equal(env.VERSION, version)
  const expected = await checksums(version)
  if (!existing) {
    release(
      'create',
      tag,
      '--draft',
      '--target',
      env.GITHUB_SHA,
      '--title',
      'Cutflow ' + version,
      '--notes',
      notes(version),
    )
  }
  const id = existing?.id ?? release('view', tag, '--json', 'databaseId', '--jq', '.databaseId')
  const metadata = () => api('releases/' + id)
  const draft = !existing || existing.draft
  const paths = files(version).map((name) => 'installers/' + name)
  release('upload', tag, ...paths, ...(existing?.draft ? ['--clobber'] : []))
  const uploaded = metadata()
  verifyAssets(uploaded, version, expected)
  if (draft) {
    assert.equal(uploaded.draft, true)
    release('edit', tag, '--draft=false', '--latest', '--target', env.GITHUB_SHA, '--notes', notes(version))
  }
  const published = metadata()
  verifyAssets(published, version, expected)
  assert.equal(published.draft, false)
  console.log('Published and verified:', published.html_url)
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run(process.argv[2])
