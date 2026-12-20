import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { access, lstat, mkdtemp, realpath, rmdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { jobId, type WorkflowCheck, type WorkflowItem } from '../core/automation'
import { validateWorkflow, type FolderWorkflow } from '../core/folderWorkflow'
import { expandJobs, folderVideos } from './folderExpansion'
import { workflowManifest } from './folderManifest'

type Role = 'folder' | 'destination'
type Invoke = (
  args: string[],
  data: unknown,
  signal?: AbortSignal,
  progress?: (value: number) => void,
) => Promise<unknown>

async function identity(path: string) {
  const info = await stat(path, { bigint: true })
  if (!info.isDirectory()) throw Error('请选择文件夹')
  return [info.dev, info.ino].join('/')
}

// Paths crossing IPC only identify folders selected in this window. Resolve
// aliases at grant time and recheck identity before every filesystem action.
export class WorkflowFolders {
  private grants = { folder: new Map<string, string>(), destination: new Map<string, string>() }
  async grant(role: Role, path: string) {
    const directory = await realpath(path)
    this.grants[role].set(directory, await identity(directory))
    return directory
  }
  async verify(role: Role, path: string) {
    const granted = this.grants[role].get(path)
    if (!granted || granted !== (await identity(path)) || path !== (await realpath(path)))
      throw Error('目录已更改，请重新选择' + (role === 'folder' ? '素材' : '输出') + '文件夹')
    return granted
  }
  async files(folder: string) {
    await this.verify('folder', folder)
    const names = await folderVideos(folder)
    if (!names.length || names.length > 500) throw Error('素材文件夹应包含 1 至 500 个视频，请检查目录和格式')
    for (const name of names)
      if (/[\p{Cc}\p{Bidi_Control}]/u.test(name)) throw Error('原片名称含控制字符，请先重命名')
    return names
  }
  async verifyDraft(draft: FolderWorkflow) {
    validateWorkflow(draft)
    const source = await this.verify('folder', draft.folder)
    if (source === (await this.verify('destination', draft.destination)))
      throw Error('请将成片输出到其他文件夹，避免再次处理成片')
    await access(draft.destination, constants.W_OK)
  }
}

async function sourceStamp(folder: string, files: string[], signal?: AbortSignal) {
  const rows: string[] = []
  for (const name of files) {
    signal?.throwIfAborted()
    const info = await lstat(join(folder, name), { bigint: true })
    if (!info.isFile()) throw Error('原片已更改，请重新预检 · ' + name)
    rows.push([info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/'))
  }
  return JSON.stringify([files, rows])
}

function prepare(draft: FolderWorkflow, files: string[]) {
  const { template } = workflowManifest(draft)
  const jobs = expandJobs(template, draft.folder, files)
  for (const job of jobs) {
    const targets = [...job.renders.map((r) => r.file), ...(job.project ? [job.project] : [])]
    for (const file of targets) {
      if (dirname(file) !== draft.destination || Buffer.byteLength(basename(file)) > 255)
        throw Error('请检查输出目录或缩短文件名 · ' + basename(file))
    }
  }
  return jobs
}
type Preview = {
  token: string
  draft: FolderWorkflow
  jobs: ReturnType<typeof prepare>
  stamp: string
}

// Reuse the precise reviewed jobs, including the original {index} for a
// trial in the middle of the list. Never rescan a folder to add new work.
export class WorkflowReview {
  private preview?: Preview
  private starting = false
  constructor(
    readonly folders: WorkflowFolders,
    private invoke: Invoke,
  ) {}
  async check(
    draft: FolderWorkflow,
    signal: AbortSignal,
    progress: (v: number) => void,
  ): Promise<WorkflowCheck> {
    this.preview = undefined
    signal.throwIfAborted()
    await this.folders.verifyDraft(draft)
    const files = await this.folders.files(draft.folder)
    const jobs = prepare(draft, files)
    const stamp = await sourceStamp(draft.folder, files, signal)
    const response = (await this.invoke(
      ['workflow', 'run', '-', '--dry-run', '--verify-edits'],
      { jobs },
      signal,
      progress,
    )) as { checked: WorkflowItem[] }
    signal.throwIfAborted()
    if (
      !Array.isArray(response.checked) ||
      response.checked.length !== files.length ||
      response.checked.some((item, i) => {
        const { project, renders } = jobs[i]
        const outputs = [...(project ? [project] : []), ...renders.map((row) => row.file)]
        return (
          item.input !== join(draft.folder, files[i]) ||
          !isDeepStrictEqual(item.files, outputs) ||
          !(item.duration > 0 && Number.isFinite(item.duration))
        )
      })
    )
      throw Error('预检清单与素材不符，请重新检查')
    const token = randomUUID()
    this.preview = { token, draft, jobs, stamp }
    return { token, items: response.checked }
  }

  async submit(
    token: string,
    index: number | null,
    confirm: (directory: string, count: number, outputs: number) => Promise<boolean>,
  ) {
    const plan = this.preview
    if (!plan || plan.token !== token) throw Error('清单已失效，请重新预检')
    const { draft, jobs } = plan
    if (index !== null && (!Number.isSafeInteger(index) || !jobs[index])) throw Error('请选择试跑素材')
    if (this.starting) throw Error('正在提交工作流')
    this.starting = true
    let trial: string | undefined
    try {
      if (index === null && !(await confirm(draft.destination, jobs.length, draft.renders.length)))
        return null
      await this.folders.verifyDraft(draft)
      const files = await this.folders.files(draft.folder)
      if ((await sourceStamp(draft.folder, files)) !== plan.stamp || this.preview !== plan)
        throw Error('素材或清单已变化，请重新预检')
      let items = jobs
      if (index !== null) {
        const directory = await mkdtemp(join(draft.destination, 'Cutflow-试跑-'))
        trial = directory
        const selected = jobs[index]
        items = [
          {
            ...selected,
            ...(selected.project && { project: join(directory, basename(selected.project)) }),
            renders: selected.renders.map((r) => ({ ...r, file: join(directory, basename(r.file)) })),
          },
        ]
      }
      // Submit performs a fresh no-overwrite check on every actual target.
      const result = (await this.invoke(['jobs', 'submit', '-', '--workflow'], { jobs: items })) as {
        id: string
      }
      if (!jobId(result.id)) throw Error('未取得后台任务编号，请查看命令行任务')
      if (index === null && this.preview === plan) this.preview = undefined
      return {
        id: result.id,
        directory: trial ? await this.folders.grant('destination', trial) : draft.destination,
      }
    } catch (error) {
      if (trial) await rmdir(trial).catch(() => {})
      throw error
    } finally {
      this.starting = false
    }
  }
}
