import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { app, shell } from 'electron'

const settings = () => join(app.getPath('userData'), 'cutflow.env')
export async function readSettings() {
  const files = app.isPackaged ? [settings()] : [join(app.getAppPath(), '.env'), settings()]
  for (const path of files) {
    const source = await readFile(path, 'utf8').catch(() => undefined)
    if (!source) continue
    for (const [key, value] of Object.entries(parseEnv(source))) {
      if (
        /^CUTFLOW_(FFMPEG|FFPROBE|WHISPER_(BIN|MODEL)|(LLM|ASR)_(URL|MODEL|KEY))$/.test(key) &&
        value &&
        !process.env[key]
      )
        process.env[key] = value
    }
  }
  const root = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'bin')
  const cli = join(
    root,
    process.platform + '-' + process.arch,
    process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli',
  )
  const model = join(root, 'models', 'ggml-base.bin')
  if (!process.env.CUTFLOW_WHISPER_BIN && existsSync(cli)) process.env.CUTFLOW_WHISPER_BIN = cli
  if (
    !process.env.CUTFLOW_ASR_URL &&
    !process.env.CUTFLOW_WHISPER_MODEL &&
    process.env.CUTFLOW_WHISPER_BIN &&
    existsSync(model)
  )
    process.env.CUTFLOW_WHISPER_MODEL = model
}

export async function showSettings() {
  const path = settings()
  const template = app.isPackaged
    ? join(process.resourcesPath, 'settings.example')
    : join(app.getAppPath(), '.env.example')
  try {
    await writeFile(path, await readFile(template), { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  shell.showItemInFolder(path)
}
