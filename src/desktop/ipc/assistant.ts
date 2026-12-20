import { dialog } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, rename, stat, unlink } from 'node:fs/promises'
import type { Clip, Project } from '../../core/types'
import type { TranscriptionScope } from '../../core/transcriptionScope'
import { parseSrt, serializeSrt } from '../../core/transcript'
import { capabilities, plan, previewSpeech, transcribe } from '../intelligence'
import { identifySpeakers } from '../speakers'
import { analyzeSilence } from '../silence'
import { transcribeTimeline, clearTranscriptCache } from '../transcription'
import { translateCaptions } from '../translation'
import { safeName, checkDestination } from './context'
import type { DesktopContext } from './context'

export function registerAssistant({ router, jobs, win, registry, analysisDir }: DesktopContext) {
  const { handle } = router
  const { run: job } = jobs
  handle('previewSpeech', (data: Uint8Array) => job('voice-preview', (s) => previewSpeech(data, s)))
  handle('dictate', (data) => job('dictation', (s) => transcribe(data, s)))
  handle('transcribe', (data: Uint8Array) => {
    jobs.cancel('voice-preview')
    return job('assistant', (s) => transcribe(data, s))
  })
  handle('clearAnalysisCache', async () => {
    if (jobs.has('assistant') || jobs.has('media-index') || jobs.has('scenes'))
      throw Error('请先暂停剪辑助手和素材分析，再清理缓存')
    await clearTranscriptCache(analysisDir)
  })
  handle('transcript', (p: Project, language: 'auto' | 'zh' | 'en', scope?: TranscriptionScope) =>
    job('assistant', async (signal, send) => {
      registry.hydrate(p)
      if (!['auto', 'zh', 'en'].includes(language)) throw Error('无效的识别语言')
      return transcribeTimeline(
        p,
        language,
        signal,
        (msg) => send('transcript-progress', msg),
        analysisDir,
        scope,
        async (detail) => {
          const choice = await dialog.showMessageBox(win, {
            type: 'question',
            message: '将所选音频发送到已配置的语音识别服务？',
            detail,
            buttons: ['取消', '发送音频并转录'],
            cancelId: 0,
            defaultId: 0,
          })
          return choice.response === 1
        },
      )
    }),
  )
  handle('translateCaptions', (lines: string[], target: string) =>
    job('assistant', (signal, send) =>
      translateCaptions(
        lines,
        target,
        signal,
        (msg) => send('transcript-progress', msg),
        async (detail) =>
          (
            await dialog.showMessageBox(win, {
              type: 'question',
              message: '发送待翻译的字幕原文？',
              detail,
              buttons: ['取消', '发送并翻译'],
              cancelId: 0,
              defaultId: 0,
            })
          ).response === 1,
      ),
    ),
  )
  handle('translateSpeech', (p: Project) =>
    job('assistant', (signal, send) => {
      registry.hydrate(p)
      if (capabilities().asr !== 'local') throw Error('原声译英需要本地 Whisper 多语言模型')
      return transcribeTimeline(
        p,
        'translate-en',
        signal,
        (msg) => send('transcript-progress', msg),
        analysisDir,
      )
    }),
  )
  handle('identifySpeakers', (p: Project, mode?: 'stereo' | 'mixed' | 'cross') =>
    job('assistant', (signal) => {
      registry.hydrate(p)
      return identifySpeakers(p, signal, mode)
    }),
  )
  handle('importSrt', async () => {
    const { filePaths } = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: '字幕文件', extensions: ['srt', 'vtt'] }],
    })
    const path = filePaths[0]
    if (!path) return null
    if (!/\.(srt|vtt)$/i.test(path) || (await stat(path)).size > 8 * 1024 * 1024)
      throw Error('请使用 8 MB 以内的 SRT 或 VTT 字幕')
    return parseSrt(await readFile(path, 'utf8'))
  })
  handle('exportSrt', async (p: Project) => {
    const t = registry.hydrate(p)
    if (!t.captions.length) throw Error('请先生成字幕')
    const { filePath } = await dialog.showSaveDialog(win, {
      defaultPath: safeName(p.name) + '.srt',
      filters: [{ name: '字幕文件', extensions: ['srt'] }],
    })
    if (!filePath) return false
    checkDestination(registry, filePath, '.srt')
    const tmp = filePath + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(tmp, serializeSrt(t.captions), { flag: 'wx' })
      await rename(tmp, filePath)
    } finally {
      await unlink(tmp).catch(() => {})
    }
    return true
  })
  handle(
    'plan',
    (
      prompt: string,
      p: Project,
      time: number,
      selected?: Clip,
      includeText = false,
      previous?: string[],
      activeSticker?: string,
    ) =>
      job('assistant', (s) =>
        plan(
          prompt,
          p,
          registry.hydrate(p),
          time,
          selected,
          s,
          includeText === true,
          previous,
          activeSticker,
        ),
      ),
  )
  handle('silence', (p: Project) =>
    job('assistant', async (signal, send) => {
      registry.hydrate(p)
      return analyzeSilence(p, signal, analysisDir, (msg) => {
        send('transcript-progress', msg)
      })
    }),
  )
}
