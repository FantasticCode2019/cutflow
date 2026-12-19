export async function record(): Promise<{ stop: () => Promise<Uint8Array>; cancel: () => void }> {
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
    const finished = new Promise<void>((resolve) => {
      recorder.ondataavailable = ({ data }) => {
        if (data.size && !failure) chunks.push(data)
      }
      recorder.onerror = () => {
        failure = new Error('录音失败，请检查麦克风后重试')
        release()
      }
      recorder.onstop = () => {
        clearTimeout(timer)
        release()
        resolve()
      }
    })
    recorder.start()
    const finish = () => {
      if (recorder.state !== 'inactive') recorder.stop()
    }
    // A missed key-up or loss of window focus must not leave the microphone open.
    timer = setTimeout(() => {
      failure = new Error('单次语音指令最长两分钟，请重新录音')
      finish()
    }, 120_000)
    return {
      async stop() {
        finish()
        await finished // the final dataavailable arrives asynchronously before stop
        if (failure) throw failure
        const result = await new Blob(chunks).arrayBuffer()
        if (failure) throw failure
        return new Uint8Array(result)
      },
      cancel() {
        failure = new DOMException('已取消录音', 'AbortError')
        chunks.length = 0
        finish()
        release()
      },
    }
  } catch {
    release()
    throw new Error('无法启动录音，请检查麦克风是否可用')
  }
}
