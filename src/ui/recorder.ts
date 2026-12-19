type SpeechPreview = {
  recognize: (data: Uint8Array) => Promise<string>
  update: (text: string) => void
  cancel: () => void
}

export async function record(
  preview?: SpeechPreview,
  onFailure?: (error: Error) => void,
): Promise<{ stop: () => Promise<Uint8Array>; cancel: () => void }> {
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch {
    throw new Error('无法使用麦克风，请检查录音设备和系统权限')
  }

  const release = () => stream.getTracks().forEach((track) => track.stop())
  try {
    const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' })
    const chunks: Blob[] = []
    let failure: Error | undefined
    let timer: ReturnType<typeof setTimeout>
    let closing = false
    let decoding = false
    let nextPreview = 1100
    const started = performance.now()
    const snapshot = async () => new Uint8Array(await new Blob(chunks).arrayBuffer())

    // Only the first WebM chunk has a header. Decode an immutable prefix, never
    // an isolated fragment. Drop intermediate ticks instead of queueing work
    // on slower machines, and reduce the cadence for long commands.
    async function refresh() {
      if (!preview || closing || decoding) return
      const elapsed = performance.now() - started
      if (elapsed < nextPreview) return
      nextPreview = elapsed + Math.max(1300, Math.min(8000, elapsed / 5))
      decoding = true
      try {
        const data = await snapshot()
        if (closing) return
        const text = await preview.recognize(data)
        if (!closing && text) preview.update(text)
      } catch {
        // A fragment can end mid-packet. Retry with the next prefix. The
        // complete recording is always transcribed separately on release.
      } finally {
        decoding = false
      }
    }
    function finish() {
      if (closing) return
      closing = true
      clearTimeout(timer)
      if (decoding) preview?.cancel()
      if (recorder.state !== 'inactive') recorder.stop()
      release()
    }
    function fail(error: Error) {
      if (failure) return
      failure = error
      chunks.length = 0
      if (!closing) {
        finish()
        onFailure?.(error)
      }
    }
    const finished = new Promise<void>((resolve) => {
      recorder.ondataavailable = ({ data }) => {
        if (!data.size || failure) return
        chunks.push(data)
        if (preview) void refresh()
      }
      recorder.onerror = () => fail(new Error('录音失败，请检查麦克风后重试'))
      recorder.onstop = () => {
        if (!closing) fail(new Error('录音中断，请检查麦克风后重试'))
        resolve()
      }
    })
    if (preview) recorder.start(300)
    else recorder.start()
    timer = setTimeout(() => fail(new Error('单次语音指令最长两分钟，请重新录音')), 120_000)
    return {
      async stop() {
        finish()
        await finished // the final dataavailable arrives asynchronously before stop
        if (failure) throw failure
        const result = await snapshot()
        if (failure) throw failure
        return result
      },
      cancel() {
        failure ??= new DOMException('已取消录音', 'AbortError')
        chunks.length = 0
        finish()
      },
    }
  } catch {
    release()
    throw new Error('无法启动录音，请检查麦克风是否可用')
  }
}
