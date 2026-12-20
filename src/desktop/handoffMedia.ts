import { join } from 'node:path'
import { audibleBus, defaultChannel, type AudioBus } from '../core/mixer'
import type { Project, Timeline } from '../core/types'
import { render } from './media/render'

type Progress = (fraction: number) => void

export async function renderMaster(
  project: Project,
  timeline: Timeline,
  destination: string,
  size: { width: number; height: number },
  bitmaps: Record<string, string>,
  progress: Progress,
  signal: AbortSignal,
  profile: '422' | 'hq',
): Promise<void> {
  if (profile !== '422' && profile !== 'hq') throw Error('ProRes 仅支持 422 和 422 HQ')
  await render(project, timeline, destination, size, bitmaps, progress, signal, { handoff: profile })
}

export function activeBuses(project: Project, timeline: Timeline) {
  const sources = new Set(project.assets.filter((a) => a.hasAudio).map((a) => a.id))
  const buses: AudioBus[] = []
  if (timeline.clips.some((c) => c.volume > 0 && sources.has(c.assetId))) buses.push('sound')
  if (timeline.music.some((m) => m.detached && m.volume > 0)) buses.push('recording')
  if (timeline.music.some((m) => !m.detached && m.volume > 0)) buses.push('music')
  return buses.filter((bus) => audibleBus(timeline.mixer, bus))
}

// Each bus keeps the same clip boundaries, fades and gain envelopes as the
// original mix. Nonlinear processing (including ducking) belongs to mix.wav
// alone. Applying it to each stem would change the mixer's sidechain inputs.
function isolate(timeline: Timeline, bus: AudioBus): Timeline {
  const channel = timeline.mixer?.[bus] ?? defaultChannel()
  return {
    ...timeline,
    effects: [],
    mixer: { [bus]: { ...channel, solo: true } },
  }
}

// The caller passes a new, private subdirectory in its staging package.
// Publish only verified WAVs and return relative names for the manifest.
export async function renderStems(
  project: Project,
  timeline: Timeline,
  directory: string,
  progress: Progress,
  signal: AbortSignal,
): Promise<string[]> {
  const buses = activeBuses(project, timeline)
  const names = ['mix.wav', ...buses.map((bus) => bus + '.wav')]
  for (const [index, name] of names.entries()) {
    signal.throwIfAborted()
    await render(
      project,
      index === 0 ? timeline : isolate(timeline, buses[index - 1]),
      join(directory, name),
      { width: 2, height: 2 },
      {},
      (fraction) => progress((index + fraction) / names.length),
      signal,
      { handoff: 'wav' },
    )
  }
  return names
}
