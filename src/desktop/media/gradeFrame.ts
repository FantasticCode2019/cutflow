import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { definition } from '../../core/effects'
import { frameClock } from '../../core/encoding'
import { frameSize } from '../../core/frameSize'
import { sliceTimeline } from '../../core/proof'
import type { Project, Timeline } from '../../core/types'
import { composeEffects } from '../effects'
import { appendMainTrack } from './mainTrack'
import { resolveOutput } from './output'
import { createRenderGraph } from './renderGraph'
import { requireOnline } from './renderInputs'
import { run } from './runtime'
import { seekStart } from './seek'
import { appendOverlays } from './videoGraph'

// Keep the frame on the export clock. Include both sides of any transition
// crossing the slice boundaries. Titles and audio come after the grade and
// must not influence matching or the scopes.
function frameSlice(t: Timeline, frame: number) {
  const clock = frameClock(t.fps ?? 30)
  const total = clock.frame(t.duration)
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= total) throw Error('请在成片中选择有效的取样帧')
  let from = Math.max(0, frame - 2),
    to = Math.min(total, frame + 3)
  const effects = t.effects?.filter((o) => !['音频', '图文'].includes(definition(o.effect).group))
  // A temporal filter needs a short lead-in to settle.
  if (
    effects?.some(
      (o) =>
        ['denoise', 'stabilize'].includes(o.effect!) &&
        o.start <= frame / clock.fps &&
        o.end > frame / clock.fps,
    )
  )
    from = Math.max(0, from - Math.ceil(clock.fps))
  const guards = [...(t.transitions ?? []), ...(t.fades ?? [])].sort((a, b) => a.start - b.start)
  for (let i = guards.length - 1; i >= 0; i--) {
    const g = guards[i]
    if (g.start * clock.fps < from && g.end * clock.fps > from)
      from = Math.max(0, Math.floor(g.start * clock.fps) - 1)
  }
  for (const g of guards)
    if (g.start * clock.fps < to && g.end * clock.fps > to)
      to = Math.min(total, Math.ceil(g.end * clock.fps) + 1)
  if (to - from > clock.fps * 12) throw Error('相邻过渡效果过长，请换一帧取样或使用合成预览')
  return {
    timeline: sliceTimeline(
      { ...t, music: [], mixer: undefined, captions: [], effects },
      from,
      to,
      clock.fps,
    ),
    local: frame - from,
  }
}

// Sample uncompressed RGB directly from the same filters as the export.
// The renderer can only provide an already hydrated project and a frame
// number. No source file, graph, or temp path crosses the IPC boundary.
export async function gradeFrame(p: Project, t: Timeline, frame: number, signal: AbortSignal) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  signal.throwIfAborted()
  const { timeline, local } = frameSlice(t, frame)
  const size = frameSize(p, 360)
  const preview = { scale: 0.5, window: { fromFrame: local, toFrame: local + 1 } }
  const output = resolveOutput(timeline, size, { preview })
  const ids = new Set(
    [...timeline.clips, ...(timeline.overlays ?? []), ...(timeline.effects ?? [])].map((o) => o.assetId),
  )
  const sources = p.assets.filter((a) => ids.has(a.id)).map((a) => ({ ...a, hasAudio: false }))
  requireOnline(sources, '调色取样')
  const plan = createRenderGraph(sources, timeline, output)
  await appendMainTrack(plan, (asset, from) => seekStart(asset, from, signal), { ratio: p.ratio })
  const { assets, graph, inputs, addInput } = plan
  const picture = appendOverlays(plan)
  const staging = await mkdtemp(join(tmpdir(), 'cutflow-grade-'))
  try {
    const layers = await composeEffects(
      timeline,
      assets,
      graph,
      addInput,
      picture,
      [],
      size.width,
      size.height,
      staging,
      signal,
      output.clock,
      { preview },
    )
    graph.push(
      layers.sound + 'anullsink',
      layers.picture +
        'trim=start_frame=' +
        local +
        ':end_frame=' +
        (local + 1) +
        ',setpts=PTS-STARTPTS,format=rgba[scope]',
    )
    const script = join(staging, 'grade.ffgraph')
    await writeFile(script, graph.join(';\n'), { signal })
    const data = await run(
      'ffmpeg',
      [
        ...inputs,
        '-filter_complex_threads',
        '2',
        '-/filter_complex',
        script,
        '-map',
        '[scope]',
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { signal, cwd: staging },
    )
    if (data.length !== size.width * size.height * 4) throw Error('该位置没有可用的调色画面，请尝试其他帧')
    return { ...size, data: new Uint8Array(data) }
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 })
  }
}
