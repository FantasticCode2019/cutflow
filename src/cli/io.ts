import { open, readFile, mkdtemp, rm, stat } from 'node:fs/promises'
import {
  fileVersion,
  ProjectConflict,
  publishNew,
  publishProject,
  rollbackOutput,
} from '../desktop/projectWrites'
import { dirname, extname, join, resolve } from 'node:path'
import { maxFileBytes } from '../desktop/projectStore'

export class CliError extends Error {
  constructor(
    public code: string,
    message: string,
    public exit = 1,
    public path?: string,
    public step?: number,
  ) {
    super(message)
  }
}
export function invalid(message: string, path?: string, step?: number): never {
  throw new CliError('USAGE', message, 2, path, step)
}
export function object(value: unknown, label: string, keys?: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    invalid(label + ' 必须为 JSON 对象')
  if (keys)
    for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(label + ' 不支持字段 ' + key)
  return value as Record<string, unknown>
}
export function text(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) invalid('请提供有效的 ' + label)
  return value
}
export function fileName(path: string, extension: string) {
  if (extname(path).toLowerCase() !== extension) invalid('请指定 ' + extension + ' 文件')
  return resolve(path)
}
export async function readText(file: string, signal: AbortSignal, limit = maxFileBytes) {
  signal.throwIfAborted()
  if (file === '-') {
    const input: Buffer[] = []
    let bytes = 0
    const cancel = () => process.stdin.destroy()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      for await (const part of process.stdin) {
        if ((bytes += part.length) > limit) invalid('标准输入过大')
        input.push(part)
      }
      signal.throwIfAborted()
      return Buffer.concat(input).toString('utf8')
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  const info = await stat(file)
  if (!info.isFile() || info.size > limit) invalid('文件过大或不是常规文件')
  return readFile(file, { encoding: 'utf8', signal })
}
export async function readJson(input: string, signal: AbortSignal, alwaysFile = false) {
  const raw =
    alwaysFile || input === '-'
      ? await readText(input, signal)
      : input.startsWith('@')
        ? await readText(input.slice(1), signal)
        : input
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown
  } catch {
    invalid('无效的 JSON，请检查格式和引号')
  }
}

export async function stamp(file: string) {
  try {
    return await fileVersion(file)
  } catch (e) {
    if (e instanceof ProjectConflict) throw new CliError('CONFLICT', e.message, 3)
    throw e
  }
}
const conflict = (file: string) => new CliError('CONFLICT', '目标已存在或已被其他程序修改 · ' + file, 3)

export async function fresh(file: string) {
  if (await stamp(file)) throw conflict(file)
  if (!(await stat(dirname(file))).isDirectory()) invalid('请指定现有的输出目录')
}

// Each output is assembled on its own volume. An existing project can only
// be replaced by the editor which loaded that exact revision. New outputs
// never replace an old file, even if another command finishes first.
export class Outputs {
  private staged: { file: string; temp: string; dir: string; original?: string }[] = []
  constructor(private signal: AbortSignal) {}
  async stage(file: string, original?: string) {
    this.signal.throwIfAborted()
    file = resolve(file)
    if (this.staged.some((s) => s.file === file)) throw conflict(file)
    if (!original) await fresh(file)
    const dir = await mkdtemp(join(dirname(file), '.cutflow-cli-'))
    const temp = join(dir, 'content' + extname(file))
    this.staged.push({ file, temp, dir, original })
    return temp
  }
  async write(file: string, data: string | Buffer, original?: string) {
    const target = await this.stage(file, original)
    const f = await open(target, 'wx', 0o600)
    try {
      await f.writeFile(data, { signal: this.signal })
      await f.sync()
    } finally {
      await f.close()
    }
  }
  async commit() {
    const published: { file: string; version?: string }[] = []
    try {
      for (const { file, temp } of this.staged.filter((s) => !s.original)) {
        this.signal.throwIfAborted()
        if (extname(file).toLowerCase() === '.cutflow') {
          published.push({ file, version: await publishProject(temp, file, undefined, this.signal) })
        } else {
          await publishNew(temp, file)
          published.push({ file, version: await stamp(file) })
        }
      }
      for (const { file, temp, original } of this.staged.filter((s) => s.original)) {
        await publishProject(temp, file, original, this.signal)
      }
      return published
    } catch (e) {
      for (const { file, version } of published) {
        if (version) await rollbackOutput(file, version).catch(() => {})
      }
      if (e instanceof ProjectConflict) throw new CliError('CONFLICT', e.message, 3)
      throw e
    }
  }
  async clean() {
    await Promise.all(this.staged.map(({ dir }) => rm(dir, { force: true, recursive: true, maxRetries: 3 })))
  }
}
