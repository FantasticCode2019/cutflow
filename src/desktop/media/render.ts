import { mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { definition } from '../../core/effects'
import type { Asset, Project, Timeline } from '../../core/types'
import type { Encoder } from '../macEncoding'
import { publishNew } from '../projectWrites'
import { composeEffects } from '../effects'
import { graphicTrack } from '../graphics'
import { seekStart } from './seek'
import { captionTrack } from './captions'
import { resolveOutput, type RenderOptions } from './output'
import { encodeComposition } from './encode'
import { applyWindow, createRenderGraph } from './renderGraph'
import { renderInputs, requireOnline } from './renderInputs'
import { HZ } from './format'
import { appendMainTrack } from './mainTrack'
import { appendOverlays, appendManifest } from './videoGraph'
import { appendMusic } from './audioGraph'

export async function protectSources(assets: Asset[], destination: string) {
  const target = resolve(destination).normalize('NFC').toLowerCase()
  if (assets.some((a) => resolve(a.path).normalize('NFC').toLowerCase() === target))
    throw new Error('导出路径与原始素材相同，请选择其他位置')
  const output = await stat(destination).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
  })
  if (!output) return
  for (const asset of assets) {
    if (asset.offline) continue
    const source = await stat(asset.path)
    if (output.dev === source.dev && output.ino === source.ino)
      throw new Error('导出路径与原始素材相同，请选择其他位置')
  }
}

export async function render(
  project: Project,
  timeline: Timeline,
  destination: string,
  size: { width: number; height: number },
  captions: Record<string, string>,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
  options: RenderOptions = {},
): Promise<Encoder> {
  signal.throwIfAborted()
  const output = resolveOutput(timeline, size, options)
  const { width, height, clock, track } = output
  const fades = timeline.fades
  if (track) {
    // Filter before allocating decoders. The full mix must retain the exact
    // sample clock, gain automation and transition history across every cut.
    const audio = track === 'audio'
    timeline = {
      ...timeline,
      music: audio ? timeline.music : [],
      overlays: audio ? undefined : timeline.overlays,
      effects: timeline.effects?.filter((o) => (definition(o.effect).group === '音频') === audio),
    }
  }
  const scope = renderInputs(project.assets, timeline, clock, output.window)
  const sources = project.assets.filter((a) => scope.ids.has(a.id))
  requireOnline(sources, options.selection ? '选区' : options.preview ? '合成预览' : '全片')
  timeline = scope.timeline
  if (scope.origin && output.window && output.audioWindow) {
    const samples = Math.round((scope.origin * HZ) / clock.fps)
    output.window = {
      fromFrame: output.window.fromFrame - scope.origin,
      toFrame: output.window.toFrame - scope.origin,
    }
    output.audioWindow = {
      first: output.audioWindow.first - samples,
      after: output.audioWindow.after - samples,
    }
  }
  await protectSources(project.assets, destination)
  const plan = createRenderGraph(sources, timeline, output)
  await appendMainTrack(plan, (asset, from) => seekStart(asset, from, signal), {
    crop: options.crop,
    ratio: project.ratio,
  })
  let picture = track === 'audio' ? '' : appendOverlays(plan, fades, scope.origin)
  const mix = track === 'video' ? [] : appendMusic(plan)
  const { assets, graph, inputs, addInput, span } = plan

  // Keep the staging file on the same volume as the destination. A cancelled
  // or failed export must never replace a previous successful export.
  const staging = await mkdtemp(join(dirname(resolve(destination)), '.cutflow-'))
  try {
    const layers = await composeEffects(
      timeline,
      assets,
      graph,
      addInput,
      picture,
      mix,
      width,
      height,
      staging,
      signal,
      clock,
      track === 'video' ? {} : options,
    )
    picture = layers.picture
    // FFconcat resolves entries as URLs and drops the rest of its base
    // path after # or ?. The encoder already runs inside this private folder.
    const manifest = (file: string) => relative(staging, file).split(sep).join('/')
    if (track !== 'audio' && timeline.captions.length) {
      for (const cue of timeline.captions) span(cue.start, cue.end)
      const path = await captionTrack(timeline.captions, captions, staging, width, height, signal, clock)
      picture = appendManifest(plan, picture, manifest(path), 'caption')
    }

    const graphics =
      track !== 'audio' &&
      (await graphicTrack(timeline, captions, staging, width, height, signal, (...args) =>
        captionTrack(...args, clock),
      ))
    if (graphics) picture = appendManifest(plan, picture, manifest(graphics), 'graphic')

    const tracks = applyWindow(plan, picture, layers.sound)
    const { encoder, path } = await encodeComposition(
      { staging, graph, inputs, ...tracks },
      output,
      onProgress,
      signal,
    )
    await options.preview?.beforePublish?.()
    signal.throwIfAborted()
    if (output.handoff) await publishNew(path, destination)
    else await rename(path, destination)
    onProgress(1)
    return encoder
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 })
  }
}
