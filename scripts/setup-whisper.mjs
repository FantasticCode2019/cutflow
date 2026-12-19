// Optional source-checkout setup. The packaged app never runs this script.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

const target = `${process.platform}-${process.arch}`
if (!['darwin-arm64', 'darwin-x64', 'win32-x64'].includes(target)) {
  throw new Error(`不支持的 Whisper 平台：${target}`)
}

const windows = process.platform === 'win32'
const root = resolve(import.meta.dirname, '..')
const cache = join(root, '.tools')
const bin = join(root, 'bin', target)
const files = windows
  ? ['ggml-base.dll', 'ggml-cpu.dll', 'ggml.dll', 'whisper.dll', 'whisper-cli.exe']
  : ['whisper-cli']
const version = '1.7.6'
const model = join(root, 'bin', 'models', 'ggml-base.bin')
const modelHash = '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'

function run(tool, args) {
  execFileSync(tool, args, { stdio: 'inherit' })
}

async function verify(path, digest) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if (hash.digest('hex') !== digest) throw new Error(`SHA-256 校验失败：${path}`)
}

async function download(stage, path, url, digest) {
  if (existsSync(path)) return verify(path, digest)
  const temp = join(stage, basename(path))
  console.log('下载', basename(path))
  run(windows ? 'curl.exe' : 'curl', [
    '-q',
    '--fail',
    '--location',
    '--proto',
    '=https',
    '--proto-redir',
    '=https',
    '--retry',
    '2',
    '--connect-timeout',
    '20',
    '--output',
    temp,
    '--url',
    url,
  ])
  await verify(temp, digest)
  await mkdir(dirname(path), { recursive: true })
  await rename(temp, path)
}

async function installCli(stage) {
  await mkdir(bin, { recursive: true })
  if (windows) {
    const archive = join(cache, 'whisper-win.zip')
    await download(
      stage,
      archive,
      `https://github.com/ggml-org/whisper.cpp/releases/download/v${version}/whisper-bin-x64.zip`,
      '0d2eca299c248f965bd0341bcb219db4b433c7f0c0ce2200d4df85765e8156a9',
    )
    run('tar.exe', ['-xf', archive, '-C', stage, ...files.map((file) => 'Release/' + file)])
    for (const file of files) await rename(join(stage, 'Release', file), join(bin, file))
  } else {
    const archive = join(cache, 'whisper.tar.gz')
    await download(
      stage,
      archive,
      `https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v${version}`,
      '166140e9a6d8a36f787a2bd77f8f44dd64874f12dd8359ff7c1f4f9acb86202e',
    )
    run('tar', ['-xzf', archive, '-C', stage])
    const build = join(stage, 'build')
    run('cmake', [
      '-S',
      join(stage, `whisper.cpp-${version}`),
      '-B',
      build,
      '-G',
      'Unix Makefiles',
      '-DCMAKE_BUILD_TYPE=Release',
      `-DCMAKE_OSX_ARCHITECTURES=${process.arch === 'arm64' ? 'arm64' : 'x86_64'}`,
      '-DBUILD_SHARED_LIBS=OFF',
      '-DGGML_METAL=OFF',
      '-DGGML_NATIVE=OFF',
      '-DGGML_OPENMP=OFF',
      '-DWHISPER_BUILD_TESTS=OFF',
      '-DWHISPER_BUILD_SERVER=OFF',
      '-DGGML_CCACHE=OFF',
    ])
    run('cmake', ['--build', build, '--target', 'whisper-cli', '--parallel', '4'])
    await rename(join(build, 'bin', 'whisper-cli'), join(bin, 'whisper-cli'))
  }
}

const needCli = files.some((file) => !existsSync(join(bin, file)))
if (!needCli && existsSync(model)) {
  await verify(model, modelHash)
} else {
  await mkdir(cache, { recursive: true })
  const stage = await mkdtemp(join(cache, 'setup-whisper-'))
  try {
    if (needCli) await installCli(stage)
    await download(
      stage,
      model,
      process.env.CUTFLOW_WHISPER_MODEL_URL?.trim() ||
        'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
      modelHash,
    )
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}
console.log(`本地 Whisper 已就绪 · ${target} · ggml-base.bin`)
