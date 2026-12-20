import type { Bridge } from '../core/bridge'
import type { useEditorProject } from './useEditorProject'

export function offlineActions(
  api: Pick<Bridge, 'connectOffline' | 'scanOffline' | 'discardImports'>,
  editor: ReturnType<typeof useEditorProject>,
  resetClipboard: () => void,
  report: (e: unknown) => void,
  notify: (s: string) => void,
) {
  return {
    pause: () => editor.playback.clock.pause(),
    async scan(ids: string[]) {
      editor.playback.clock.pause()
      try {
        const found = await api.scanOffline(ids)
        return editor.isCurrent() ? found : null
      } catch (e) {
        report(e)
        return null
      }
    },
    async connect(id: string, matched: boolean) {
      editor.playback.clock.pause()
      try {
        const file = await api.connectOffline(id, matched)
        if (!file) return false
        let accepted = false
        try {
          accepted = editor.reconnect(id, file)
          if (!accepted) throw Error('当前工程已变化，请重新连接')
        } finally {
          if (!accepted) api.discardImports([file.id])
        }
        api.discardImports([id])
        resetClipboard()
        notify('已重新连接 · ' + file.name + '，请保存工程')
        return true
      } catch (e) {
        report(e)
        return false
      }
    },
  }
}
