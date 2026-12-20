import type { Asset, Timeline } from '../../core/types'
import type { Output } from './output'
import { stereo } from './format'
import { input } from './runtime'

export function checkRange(value: number, min: number, max: number) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error('时间线参数异常，请检查剪辑指令')
}

// Input indices are global to one FFmpeg invocation. Each stage must get
// its slot from this allocator, even when it adds no visible video labels.
export function createRenderGraph(sources: Asset[], timeline: Timeline, output: Output) {
  const assets = new Map(sources.map((asset) => [asset.id, asset]))
  const inputs: string[] = []
  const graph: string[] = []
  let nextSlot = 0
  function addInput(path: string, mode?: 'loop' | 'manifest' | { seek: number }) {
    if (mode === 'loop') inputs.push('-stream_loop', '-1')
    // Only generated caption and graphic manifests may use per-image options.
    if (mode === 'manifest') inputs.push('-f', 'concat', '-safe', '0')
    if (typeof mode === 'object' && mode.seek) {
      // Restore the source timebase for every cut sharing this decoder.
      inputs.push('-ss', String(mode.seek), '-noaccurate_seek', '-itsoffset', String(mode.seek))
    }
    if (output.track) inputs.push(output.track === 'audio' ? '-vn' : '-an')
    const source =
      mode === 'manifest' ? ['-protocol_whitelist', 'file', '-i', path] : input(path, output.clock.rate)
    inputs.push('-threads', '2', ...source)
    return nextSlot++
  }
  const span = (start: number, end: number) => {
    checkRange(start, 0, timeline.duration)
    checkRange(end, start, timeline.duration + 1e-6)
  }

  return { timeline, output, assets, inputs, graph, addInput, span }
}

export type RenderGraph = ReturnType<typeof createRenderGraph>

// Slice only the final composite. Transitions, animated captions, audio
// filters and music must see the same history as a full project export.
export function applyWindow({ graph, output }: RenderGraph, picture: string, sound: string) {
  const { window, clock } = output
  if (!window) return { picture, sound }
  const { timeBase } = clock
  const { fromFrame, toFrame } = window
  const { first, after } = output.audioWindow!
  if (output.track !== 'audio')
    graph.push(
      `${picture}trim=start_frame=${fromFrame}:end_frame=${toFrame},settb=${timeBase},setpts=N[windowVideo]`,
    )
  if (output.track !== 'video')
    graph.push(
      `${sound}${stereo},apad=whole_len=${after},atrim=start_sample=${first}:end_sample=${after},asetpts=N/SR/TB[windowAudio]`,
    )
  return { picture: '[windowVideo]', sound: '[windowAudio]' }
}
