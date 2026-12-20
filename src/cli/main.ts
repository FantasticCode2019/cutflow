#!/usr/bin/env node
import { TrackingGapError } from '../core/trackingFollow'
import { version } from '../../package.json'
import { shutdownChildren } from '../desktop/childProcesses'
import { parse } from './args'
import { execute } from './commands'
import { CliError, Outputs } from './io'
import { configure } from './runtime'
import { serve } from './mcpServer'
import { jobsCommand, worker } from './jobs'

const argv = process.argv.slice(2)
const json = argv.includes('--json')
const ctrl = new AbortController()
const { signal } = ctrl
const outputs = new Outputs(signal)
for (const s of ['SIGINT', 'SIGTERM'] as const)
  process.on(s, () => ctrl.abort(new CliError('CANCELLED', '任务已取消', s === 'SIGINT' ? 130 : 143)))
async function main() {
  if (argv[0] === '--job-worker') return worker(argv[1], ctrl)
  const args = parse(argv)
  const command = args.command
  let result: unknown
  if (args.help) result = args.help
  else if (command === 'version') result = version
  else if (args.args) {
    if (command !== 'schema' && command !== 'jobs' && !(command === 'workflow' && args.flag('background')))
      await configure(args.optional('config'), signal)
    if (command === 'mcp' && args.args[0] === 'serve') return serve(args, signal)
    if (command === 'mcp' && (args.optional('root') || args.flag('allow-write') || args.flag('allow-export')))
      throw new CliError('USAGE', '这些选项仅供 mcp serve 使用', 2)
    let last = -1
    const progress = (v: number | string) => {
      if (!args.flag('progress')) return
      if (typeof v === 'number') {
        if (Math.floor(v * 100) === last && !args.flag('verify-edits')) return
        last = Math.floor(v * 100)
      }
      process.stderr.write(JSON.stringify({ command, progress: v }) + '\n')
    }
    const dispatch = command === 'jobs' || command === 'workflow' ? jobsCommand : execute
    result = await dispatch(args, {
      signal,
      out: outputs,
      remote: args.flag('allow-remote'),
      dry: args.flag('dry-run'),
      progress,
    })
    signal.throwIfAborted()
    await outputs.commit()
  }
  const output = json
    ? JSON.stringify({ ok: true, command, result })
    : typeof result === 'string'
      ? result
      : JSON.stringify(result, null, 2)
  process.stdout.write(output + '\n')
}
main()
  .catch((error) => {
    const e = signal.aborted ? signal.reason : error
    const code =
      e instanceof CliError
        ? e.code
        : e?.code === 'ENOENT'
          ? 'NOT_FOUND'
          : e?.code === 'EEXIST'
            ? 'CONFLICT'
            : 'FAILED'
    const message = e instanceof Error ? e.message : String(e)
    process.exitCode = e instanceof CliError ? e.exit : code === 'CONFLICT' ? 3 : 1
    if (json) {
      const failure =
        e instanceof TrackingGapError
          ? { code: 'TRACKING_GAP', message, reviewRanges: e.reviewRanges }
          : e instanceof CliError
            ? { code, message, path: e.path, step: e.step }
            : { code, message }
      process.stdout.write(JSON.stringify({ ok: false, error: failure }) + '\n')
    } else process.stderr.write('Cutflow · ' + message + '\n')
  })
  .finally(async () => {
    await shutdownChildren()
    await outputs.clean()
  })
