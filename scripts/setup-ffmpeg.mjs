// Build-time only. The app never downloads or installs executables.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const cache = join(root, '.tools', 'ffmpeg')
const builds = {
  'darwin-arm64': {
    url: 'https://github.com/ChanTrail/FFmpeg-Builds-Full/releases/download/20261216/ffmpeg-2a475454f8-macos-arm64.tar.xz',
    sha256: '3451bebe79bde2035ced7881cc5cad972d522532b03e17021bb281eebfbcdad9',
    files: {
      ffmpeg: [
        'ffmpeg-2a475454f8-macos-arm64/bin/ffmpeg',
        'c50841fe90b910dfde62e458ef92f201103dbcd5d1def5a6ef7e701ed862002e',
      ],
      ffprobe: [
        'ffmpeg-2a475454f8-macos-arm64/bin/ffprobe',
        'e8b1743eaace660032418112d738af67782fa7a9919dcbbdb817fe5c679a4ce7',
      ],
      'FFmpeg-LICENSE.txt': [
        'ffmpeg-2a475454f8-macos-arm64/LICENSE',
        '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903',
      ],
      'FFmpeg-BUILDINFO.txt': [
        'ffmpeg-2a475454f8-macos-arm64/BUILDINFO.info',
        '526348336742c4b7c89c21d87a887ae2633761a7efb60c081cc171384e8d5d8f',
      ],
    },
  },
  'win32-x64': {
    url: 'https://github.com/GyanD/codexffmpeg/releases/download/8.1.2/ffmpeg-8.1.2-full_build.zip',
    sha256: 'b8cdefab5f50590a076c27c2b56b0294a0e6154faded28ba1ba05ebc4f801f57',
    files: {
      'ffmpeg.exe': [
        'ffmpeg-8.1.2-full_build/bin/ffmpeg.exe',
        'ad8f211bc894755e0061c55ab280ae00e8d3d4f15a8cc4372b24cfa247b5942e',
      ],
      'ffprobe.exe': [
        'ffmpeg-8.1.2-full_build/bin/ffprobe.exe',
        '9df3b0b5275e830961df6d94e1f7a71121a7abd5ff708e9fec8a0b6084a55015',
      ],
      'FFmpeg-LICENSE.txt': [
        'ffmpeg-8.1.2-full_build/LICENSE',
        '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903',
      ],
      'FFmpeg-BUILDINFO.txt': [
        'ffmpeg-8.1.2-full_build/README.txt',
        '09124e0f7c3d43d9054c62726a176371e8b99960732f51ddd68c6ae68982f434',
      ],
    },
  },
}

function run(name, args) {
  execFileSync(process.platform === 'win32' ? name + '.exe' : name, args, { stdio: 'inherit' })
}

async function matches(path, digest) {
  if (!existsSync(path)) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex') === digest
}

async function verify(path, digest) {
  if (!(await matches(path, digest))) throw new Error(`SHA-256 校验失败或文件缺失：${path}`)
}

async function download(stage, build) {
  const name = basename(build.url)
  const archive = join(cache, name)
  if (existsSync(archive)) {
    await verify(archive, build.sha256)
  } else {
    const temp = join(stage, name)
    console.log('下载', name)
    run('curl', [
      '-q',
      '--fail',
      '--location',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      '--retry',
      '3',
      '--connect-timeout',
      '30',
      '--output',
      temp,
      '--url',
      build.url,
    ])
    await verify(temp, build.sha256)
    await rename(temp, archive)
  }
  return archive
}

async function install(target, verifyOnly) {
  const build = builds[target]
  const bin = join(root, 'bin', target)
  const files = Object.entries(build.files).map(([name, [member, hash]]) => ({
    member,
    hash,
    destination: join(bin, name),
  }))
  const installed = await Promise.all(files.map(({ destination, hash }) => matches(destination, hash)))
  const missing = files.find((_, i) => !installed[i])
  if (!missing) return
  if (verifyOnly) throw new Error(`运行时校验失败：${missing.destination}`)
  await mkdir(cache, { recursive: true })
  const stage = await mkdtemp(join(cache, 'setup-'))
  try {
    const archive = await download(stage, build)
    run('tar', ['-xf', archive, '-C', stage, ...files.map(({ member }) => member)])
    for (const { member, hash } of files) await verify(join(stage, member), hash)
    await mkdir(bin, { recursive: true })
    for (const { destination, member } of files) {
      const temp = join(stage, member)
      if (target === 'darwin-arm64' && !destination.endsWith('.txt')) await chmod(temp, 0o755)
      await rename(temp, destination)
    }
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

const args = process.argv.slice(2)
const verifyOnly = args.includes('--verify')
const targets = args.filter((arg) => arg !== '--verify')
const target = targets[0] ?? `${process.platform}-${process.arch}`
if (targets.length > 1 || (target !== 'all' && !Object.hasOwn(builds, target))) {
  throw new Error('用法 node scripts/setup-ffmpeg.mjs [darwin-arm64|win32-x64|all] [--verify]')
}
for (const name of target === 'all' ? Object.keys(builds) : [target]) {
  await install(name, verifyOnly)
  console.log(`FFmpeg 与 FFprobe 校验通过 · ${name}`)
}
