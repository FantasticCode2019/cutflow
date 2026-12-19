import { dialog } from 'electron'
import type { DesktopContext } from './context'
import { checkAssetCount } from '../../core/document'
import { skillDefinition, skillInputs } from '../../core/skills/catalog'
import { validateSkill, type SkillResult } from '../../core/skills/schema'
import { executeSkill } from '../skills/execute'
import { probe } from '../media/assets'
import { mediaFingerprint } from '../projectMedia'
import { stillFormat } from '../stills'
import { validMedia } from '../assetRegistry'

export function registerSkills({ router, jobs, registry, win }: DesktopContext) {
  router.handle('runSkill', (request, count) => {
    let published: SkillResult | undefined
    return jobs
      .run('skill', async (signal) => {
        const { tool, ids } = request
        const def = skillDefinition(tool)
        const params = validateSkill(def, request.params)
        const inputs = ids.map((id) => {
          const a = registry.assets.get(id)
          if (!a) throw Error('请重新导入素材')
          return a
        })
        skillInputs(tool, inputs)
        if (request.previewAt !== undefined)
          return executeSkill({ tool, inputs, params, signal }, undefined, request.previewAt)
        const ingest = def.output === 'video' || def.output === 'png'
        if (ingest) checkAssetCount(count + 1)
        if (tool === 'sequence' && !inputs.length) {
          const { filePaths, canceled } = await dialog.showOpenDialog(win, {
            title: '选择要合成的图片序列',
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: '静态图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
          })
          if (canceled || !filePaths.length) return null
          if (filePaths.length > def.maxInputs) throw Error('图片数量超过限制')
          for (const path of filePaths) {
            signal.throwIfAborted()
            if (!validMedia(path) || !stillFormat(path)) throw Error('请选择本地静态图片')
            const file = await probe(path, signal)
            file.fingerprint = await mediaFingerprint(path)
            inputs.push(file)
          }
        }
        signal.throwIfAborted()
        let dir: string | undefined
        if (def.output !== 'analysis') {
          const { filePaths, canceled } = await dialog.showOpenDialog(win, {
            title: def.title + ' · 选择保存新文件的文件夹',
            buttonLabel: '保存到此文件夹',
            properties: ['openDirectory', 'createDirectory'],
          })
          if (canceled || !filePaths.length) return null
          dir = filePaths[0]
        }
        const result = await executeSkill({ tool, inputs, params, signal }, dir)
        if (result.file) published = result
        if (ingest && result.file) {
          try {
            const [asset] = await registry.ingest([result.file], signal)
            return { ...result, asset }
          } catch {
            signal.throwIfAborted()
            return { ...result, message: '新文件已保存，未能自动加入素材库。请手动导入。' }
          }
        }
        return result
      })
      .catch((error: unknown) => {
        // Once renamed, a complete file belongs to the user even if they cancel ingestion.
        if (published) return { ...published, message: '已停止导入，完整文件已保留在下方路径。' }
        if (error instanceof Error && error.name === 'AbortError') return { message: '已取消任务。' }
        throw error
      })
  })
}
