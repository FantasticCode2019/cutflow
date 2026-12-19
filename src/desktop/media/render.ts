import { mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Asset, Project, Timeline } from '../../core/types'
import type { Encoder } from '../macEncoding'
import { composeEffects } from '../effects'
import { graphicTrack } from '../graphics'
import { seekStart } from './seek'
import { captionTrack } from './captions'
import { resolveOutput, type RenderOptions } from './output'
import { encodeComposition } from './encode'
import { applyWindow, createRenderGraph } from './renderGraph'
import { appendMainTrack } from './mainTrack'
import { appendOverlays, appendManifest } from './videoGraph'
import { appendMusic } from './audioGraph'

async function protectSources(assets: Asset[], destination: string) {
  const output = await stat(destination).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
  })
  if (!output) return
  for (const asset of assets) {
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
  const { width, height, clock } = output
  await protectSources(project.assets, destination)
  const plan = createRenderGraph(project.assets, timeline, output)
  await appendMainTrack(plan, (asset, from) => seekStart(asset, from, signal), options.crop)
  let picture = appendOverlays(plan)
  const mix = appendMusic(plan)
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
      options,
    )
    picture = layers.picture
    if (timeline.captions.length) {
      for (const cue of timeline.captions) span(cue.start, cue.end)
      const path = await captionTrack(timeline.captions, captions, staging, width, height, signal, clock)
      picture = appendManifest(plan, picture, path, 'caption')
    }

    const graphics = await graphicTrack(timeline, captions, staging, width, height, signal, (...args) =>
      captionTrack(...args, clock),
    )
    if (graphics) picture = appendManifest(plan, picture, graphics, 'graphic')

    const tracks = applyWindow(plan, picture, layers.sound)
    const { encoder, path } = await encodeComposition(
      { staging, graph, inputs, ...tracks },
      output,
      onProgress,
      signal,
    )
    await options.preview?.beforePublish?.()
    signal.throwIfAborted()
    await rename(path, destination)
    onProgress(1)
    return encoder
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 })
  }
}
