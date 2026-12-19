// Local developer bridge to the sibling ffmpeg-skill checkout.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { constants } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

const tools = new Set(
  `audio background batch broll caption check color cropdetect cut deinterlace denoise export
fit freeze graphics grid insert join look loop loudness metadata multicam overlay pad probe proxy redact
render report reverse scenes sequence silence speedramp sphere stabilize straighten sync verify waveform`.split(
    /\s+/,
  ),
)
const root = resolve(import.meta.dirname, '..')
const windows = process.platform === 'win32'
const platform = process.platform + '-' + process.arch
const runtime = join(root, 'bin', platform)

function xmlPath(path) {
  const escapes = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
    '\r': '&#13;',
    '\n': '&#10;',
    '\t': '&#9;',
  }
  return (windows ? path.replaceAll('\\', '/') : path).replace(/[&<>"'\r\n\t]/g, (c) => escapes[c])
}

async function environment() {
  if (!['darwin', 'win32'].includes(process.platform)) throw Error('仅支持 macOS 和 Windows')
  for (const name of ['ffmpeg', 'ffprobe']) {
    if (!existsSync(join(runtime, name + (windows ? '.exe' : ''))))
      throw Error('请在 Cutflow 目录执行 npm run setup:ffmpeg，缺少 ' + platform + ' 的 ' + name)
  }

  const config = join(root, '.tools', 'skill', platform)
  const cache = join(config, 'cache')
  const file = join(config, 'fonts.conf')
  const fonts = windows ? join(process.env.SystemRoot || 'C:\\Windows', 'Fonts') : '/System/Library/Fonts'
  const family = windows ? 'Microsoft YaHei' : 'PingFang SC'
  await mkdir(cache, { recursive: true })
  // Publish atomically so parallel invocations never read a partial config.
  const temp = file + '.' + process.pid + '.tmp'
  await writeFile(
    temp,
    `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir>${xmlPath(fonts)}</dir>
  <cachedir>${xmlPath(cache)}</cachedir>
  <match target="pattern">
    <test name="family"><string>DejaVu Sans</string></test>
    <edit name="family" mode="prepend"><string>${family}</string></edit>
  </match>
</fontconfig>
`,
  )
  await rename(temp, file)
  const env = { ...process.env }
  // Win32 treats Path and PATH as the same key. Leave one unambiguous entry.
  if (windows) for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k]
  env.PATH = [runtime, process.env.PATH].filter(Boolean).join(delimiter)
  env.FONTCONFIG_FILE = file
  env.FONTCONFIG_PATH = config
  env.XDG_CACHE_HOME = cache
  env.PYTHONDONTWRITEBYTECODE = '1'
  env.PYTHONUTF8 = '1'
  env.FFMPEG_SKILL_ASR_MODEL ||= join(root, 'bin', 'models', 'ggml-base.bin')
  return env
}

function python(env) {
  const candidates = env.PYTHON
    ? [[env.PYTHON]]
    : windows
      ? [['py', '-3'], ['python'], ['python3']]
      : [['python3'], ['python']]
  for (const [exe, ...args] of candidates) {
    const probe = spawnSync(exe, [...args, '-B', '-c', 'import sys; sys.exit(sys.version_info < (3, 10))'], {
      env,
      stdio: 'ignore',
      windowsHide: true,
    })
    if (probe.status === 0) return [exe, ...args]
  }
  throw Error('需要 Python 3.10 或更高版本，可用 PYTHON 指定解释器路径')
}

async function main([tool, ...args]) {
  if (tool === '--list') {
    console.log([...tools].join('\n'))
    return 0
  }
  if (!tool || tool === '--help' || tool === '-h') {
    console.log(
      'node scripts/skill.mjs <工具名> [参数...]\n' +
        [...tools].join(' ') +
        '\n另支持 crop 别名。各工具参数见 <工具名> --help。',
    )
    return tool ? 0 : 2
  }
  if (!tools.has(tool) && tool !== 'crop') throw Error('未知工具，请用 --list 查看工具名')
  const script = resolve(root, '..', 'ffmpeg-skill', 'scripts', tool + '.py')
  if (!existsSync(script)) throw Error('缺少本地工具 ' + script + '，请确认 ffmpeg-skill 与 Cutflow 目录并列')
  const env = await environment()
  const [exe, ...prefix] = python(env)
  // Inherit the caller's working directory and streams. No shell expansion.
  const result = spawnSync(exe, [...prefix, '-B', script, ...args], { env, stdio: 'inherit', shell: false })
  if (result.error) throw result.error
  return result.status ?? 128 + (constants.signals[result.signal] ?? 1)
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
