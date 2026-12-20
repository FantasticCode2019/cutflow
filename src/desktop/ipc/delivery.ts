import { dialog } from 'electron'
import { basename, resolve } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { Project } from '../../core/types'
import type { ProofStats } from '../../core/proof'
import type { QueueAction, QueueRequest } from '../../core/exportQueue'
import { exportWindow } from '../../core/exportRange'
import { delivery } from '../../core/delivery'
import { projectEncoding, type Encoding } from '../../core/encoding'
import { checkQuality, frameSize, type Quality } from '../../core/frameSize'
import { batchAssets } from '../../core/mediaRoles'
import { exportWarning } from '../exportSpace'
import { renderDelivery } from '../segmentedExport'
import { movieSources, requireOnline } from '../media/renderInputs'
import { reviewHandoff, exportHandoff } from '../handoff'
import { handoffTargets } from '../../core/handoff'
import { packageProject } from '../portable'
import { batchExport, proof } from '../delivery'
import { deliveryJobs } from '../warmProof'
import { checkSources, mediaFingerprint } from '../projectMedia'
import { safeName, checkDestination } from './context'
import type { DesktopContext } from './context'

export function registerDelivery({
  router,
  jobs,
  win,
  registry,
  proofDir,
  store,
  queue,
  review,
}: DesktopContext) {
  const { handle } = router
  const { paths } = registry
  let proofId: string | undefined
  const { job, priority, warmProof } = deliveryJobs({ jobs, queue, registry, proofDir }, () =>
    proofId ? paths.get(proofId) : undefined,
  )
  handle('warmProof', warmProof)
  handle(
    'proof',
    (
      p: Project,
      frames: Record<string, string>,
      platform: string = 'current',
      quality: Quality = 720,
      selection?: [number, number],
    ) =>
      job('proof', async (signal, send) => {
        registry.hydrate(p, true)
        let stats: ProofStats | undefined
        const path = await proof(
          p,
          proofDir,
          frames,
          (v) => {
            send('proof-progress', v)
          },
          signal,
          platform,
          quality,
          selection,
          (value) => {
            stats = value
          },
        )
        signal.throwIfAborted()
        if (!stats) throw Error('预览未完成')
        if (proofId) paths.delete(proofId)
        proofId = randomUUID()
        paths.set(proofId, path)
        return { ...stats, url: 'cutmedia://local/' + proofId }
      }),
  )
  handle('reviewHandoff', (p, target, q) => {
    registry.hydrate(p, true)
    return reviewHandoff(p, target, q)
  })
  handle('exportHandoff', (p, target, q, frames) =>
    job('export', async (signal, send) => {
      registry.hydrate(p, true)
      const { filePaths, canceled } = await dialog.showOpenDialog(win, {
        title: '选择交接目录 · ' + handoffTargets[target].name,
        properties: ['openDirectory', 'createDirectory'],
      })
      if (canceled || !filePaths.length) return null
      const result = await exportHandoff(
        p,
        target,
        q,
        filePaths[0],
        frames,
        (v) => send('progress', v),
        signal,
      )
      return result.directory
    }),
  )
  handle('packageProject', (p: Project) =>
    job('export', async (signal, send) => {
      registry.hydrate(p)
      const { filePaths } = await dialog.showOpenDialog(win, {
        title: '选择工程打包目录',
        properties: ['openDirectory', 'createDirectory'],
      })
      if (!filePaths.length) return null
      const file = await packageProject(p, filePaths[0], (fraction) => send('progress', fraction), signal)
      await store.remember(file).catch(() => {})
      return file
    }),
  )
  // Reserve a destination across async source checks and the queue's initial file stat.
  const writing = new Set<string>()
  async function withDestination<T>(path: string, work: () => Promise<T>) {
    const key = resolve(path).toLowerCase()
    if (writing.has(key) || queue.isReserved(path)) throw Error('此文件已有导出任务，请使用其他文件名')
    writing.add(key)
    try {
      return await work()
    } finally {
      writing.delete(key)
    }
  }
  async function chooseVideo(p: Project, platform: string, selection?: [number, number]) {
    const { filePath } = await dialog.showSaveDialog(win, {
      defaultPath:
        safeName(p.name) +
        (platform === 'current' ? '' : '-' + platform) +
        (selection ? '-选区' : '') +
        '.mp4',
      filters: [{ name: 'MP4', extensions: ['mp4'] }],
    })
    if (filePath) checkDestination(registry, filePath, '.mp4')
    return filePath
  }
  async function chooseBatch() {
    const { filePaths } = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择批量导出目录',
    })
    return filePaths[0]
  }
  async function location(
    p: Project,
    quality: number,
    platform: string,
    encoding: Encoding | undefined,
    batch: boolean,
    signal: AbortSignal,
    selection?: [number, number],
    inputs?: string[],
    segmentSeconds?: number,
  ) {
    for (;;) {
      const path = batch ? await chooseBatch() : await chooseVideo(p, platform, selection)
      signal.throwIfAborted()
      if (!path) return
      const detail = await exportWarning(
        path,
        batch,
        p,
        quality,
        encoding,
        selection,
        inputs,
        segmentSeconds ? queue.segmentDirectory : undefined,
      )
      signal.throwIfAborted()
      if (!detail) return path
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: '目标磁盘可能没有足够的空间',
        detail,
        buttons: ['取消', '重新选择位置', '仍要导出'],
        cancelId: 0,
        defaultId: 1,
      })
      signal.throwIfAborted()
      if (response === 2) return path
      if (!response) return
    }
  }
  handle('qualitySources', (ids) =>
    jobs.run('quality-sources', async (signal) => {
      const missing: string[] = []
      for (const id of new Set(ids)) {
        signal.throwIfAborted()
        const asset = registry.assets.get(id)
        if (!asset) {
          missing.push(id)
          continue
        }
        const actual = await mediaFingerprint(asset.path).catch(() => null)
        if (!actual || (asset.fingerprint && actual !== asset.fingerprint)) missing.push(id)
      }
      return missing
    }),
  )
  handle('qualityList', () => review.list())
  handle('qualityPick', async () => {
    const response = await dialog.showOpenDialog(win, {
      title: '选择要质检的 MP4 成片',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }],
    })
    if (response.canceled) return []
    if (response.filePaths.length > 1000) throw Error('一次最多检查 1000 个视频')
    return review.add(response.filePaths) ?? []
  })
  handle('qualityDetail', (id) => review.detail(id))
  handle('qualityMark', (id, index, intentional) => review.mark(id, index, intentional))
  handle('qualityAction', (action, id) => review.action(action, id))
  handle('exportQueue', async () => {
    await queue.ready
    return queue.list()
  })
  handle('queueAction', (action: QueueAction, id?: string) => {
    if (action === 'retry' || action === 'resume') {
      const item = queue.list().find((item) => item.id === id)
      if (item && item.mode !== 'batch') {
        checkDestination(registry, item.path, '.mp4')
        if (writing.has(resolve(item.path).toLowerCase())) throw Error('此文件正在导出中')
      }
      return priority(() => queue.action(action, id))
    }
    return queue.action(action, id)
  })
  handle('enqueueExport', (request: QueueRequest) =>
    job('export', async (signal) => {
      const { project, mode, quality, platform } = request
      const timeline = registry.hydrate(project, true)
      checkQuality(quality)
      const encoding = projectEncoding(project, request.encoding)
      if (request.selection !== undefined && mode === 'batch')
        exportWindow(timeline.duration, encoding.fps, request.selection, mode)
      if (!timeline.duration || !['movie', 'batch', 'flat'].includes(mode)) throw Error('无效的导出设置')
      delivery(project, platform)
      if (mode === 'batch') requireOnline(batchAssets(project, request.batchInputs), '批量导出')
      else movieSources(project.assets, timeline, encoding.fps, request.selection)
      const path = await location(
        project,
        quality,
        platform,
        encoding,
        mode === 'batch',
        signal,
        request.selection,
        request.batchInputs,
        request.segmentSeconds,
      )
      signal.throwIfAborted()
      if (!path) return null
      return mode === 'batch'
        ? queue.enqueue(request, path)
        : withDestination(path, () => queue.enqueue(request, path))
    }),
  )
  handle(
    'batch',
    (p: Project, q: Quality, id: string, encoding?: Encoding, inputs?: string[], inspect?: boolean) =>
      job('export', async (signal, send) => {
        registry.hydrate(p, true)
        checkQuality(q)
        encoding = projectEncoding(p, encoding)
        const assets = batchAssets(p, inputs)
        requireOnline(assets, '批量导出')
        const dir = await location(p, q, id, encoding, true, signal, undefined, inputs)
        if (!dir) return null
        await checkSources({ ...p, assets }, true, signal)
        return batchExport(
          p,
          dir,
          q,
          id,
          (v) => send('progress', v),
          signal,
          false,
          encoding,
          inputs,
          inspect ? (file) => review.add([file]) : undefined,
        )
      }),
  )
  handle(
    'exportVideo',
    (
      p: Project,
      quality: Quality,
      captions: Record<string, string>,
      platform: string = 'current',
      flatten: boolean = false,
      encoding?: Encoding,
      selection?: [number, number],
      inspect?: boolean,
      segmentSeconds?: number,
    ) =>
      job('export', async (signal, send) => {
        const timeline = registry.hydrate(p, true)
        const { template, project } = delivery(p, platform)
        checkQuality(quality)
        const settings = projectEncoding(p, encoding)
        const assets = movieSources(project.assets, timeline, settings.fps, selection)
        if (!timeline.duration) throw Error('无效的导出设置')
        const filePath = await location(
          p,
          quality,
          platform,
          settings,
          false,
          signal,
          selection,
          undefined,
          segmentSeconds,
        )
        if (!filePath) return null
        signal.throwIfAborted()
        return withDestination(filePath, async () => {
          await checkSources({ ...project, assets }, false, signal)
          await renderDelivery(
            project,
            timeline,
            filePath,
            frameSize(project, quality),
            captions,
            (v) => send('progress', v),
            signal,
            { ...template, encoding: settings, selection },
            segmentSeconds
              ? {
                  seconds: segmentSeconds,
                  directory: queue.segmentDirectory,
                  report: (s) => send('export-segments', s),
                }
              : undefined,
          )
          if (inspect) review.add([filePath])
          if (flatten) {
            const path = filePath + '.' + randomUUID().slice(0, 8) + '.json'
            await writeFile(
              path,
              JSON.stringify(
                { clips: [{ src: basename(filePath) }], output: 'rendered-' + basename(filePath) },
                null,
                2,
              ),
              { flag: 'wx' },
            )
            return path
          }
          return filePath
        })
      }),
  )
}
