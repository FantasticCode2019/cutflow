import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fresh, invalid, text } from './io'

// The user selects a trusted local workspace once, at process launch. Resolve
// both portable-project media and output parents before any media I/O.
export class Workspace {
  private constructor(readonly root: string) {}
  static async open(root: string) {
    const path = await realpath(root)
    if (!(await stat(path)).isDirectory() || dirname(path) === path) invalid('--root 必须为指定的工作目录')
    return new Workspace(path)
  }
  private inside(file: string) {
    const diff = relative(this.root, file)
    if (isAbsolute(diff) || diff === '..' || diff.startsWith('..' + sep)) invalid('路径超出授权的工程目录')
    return file
  }
  private path(raw: unknown) {
    const path = text(raw, '相对路径')
    if (
      isAbsolute(path) ||
      path.includes('\\') ||
      path.includes(':') ||
      path.split('/').some((x) => !x || x === '..' || x === '.')
    )
      invalid('只接受工作目录下的相对路径')
    return this.inside(resolve(this.root, path))
  }
  async input(raw: unknown) {
    return this.inside(await realpath(this.path(raw)))
  }
  async media(files: string[]) {
    for (const f of files) {
      if (typeof f !== 'string' || !isAbsolute(f) || /^[\\/]{2}/.test(f)) invalid('工程引用了无效的素材')
      this.inside(await realpath(this.inside(f)))
    }
  }
  async output(raw: unknown) {
    const file = this.path(raw)
    const checked = resolve(this.inside(await realpath(dirname(file))), basename(file))
    await fresh(checked)
    return checked
  }
}
