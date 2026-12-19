import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { app, shell, safeStorage } from 'electron'
import { ModelConfig, bundledFiles, loadConfig } from './modelSettings'

const settings = () => join(app.getPath('userData'), 'cutflow.env')
let external: NodeJS.ProcessEnv
export let modelConfig: ModelConfig
export async function readSettings() {
  if (!external) {
    const dev = app.isPackaged ? '' : await readFile(join(app.getAppPath(), '.env'), 'utf8').catch(() => '')
    external = parseEnv(dev)
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('CUTFLOW_') && value) external[key] = value
    }
  }
  const root = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'bin')
  const cli = join(
    root,
    process.platform + '-' + process.arch,
    process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli',
  )
  const model = join(root, 'models', 'ggml-base.bin')
  const source = await loadConfig(settings()).catch(() => '')
  modelConfig = new ModelConfig(
    settings(),
    source,
    external,
    bundledFiles(cli, model),
    process.env,
    safeStorage,
  )
}

export async function showSettings() {
  const path = settings()
  const template = app.isPackaged
    ? join(process.resourcesPath, 'settings.example')
    : join(app.getAppPath(), '.env.example')
  try {
    await writeFile(path, await readFile(template), { flag: 'wx', mode: 0o600 })
    await readSettings()
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  shell.showItemInFolder(path)
}
