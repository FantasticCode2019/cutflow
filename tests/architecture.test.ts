import assert from 'node:assert/strict'
import { isBuiltin } from 'node:module'
import { test } from 'node:test'
import { build } from 'esbuild'

test('client, desktop and core keep their runtime boundaries and load without import cycles', async () => {
  // Use the actual resolved JS graph. Type-only references (including the
  // shared project and bridge types) do not load code in either process.
  const { metafile } = await build({
    entryPoints: [
      'src/main.tsx',
      'src/desktop/main.ts',
      'src/desktop/preload.ts',
      'src/desktop/media.ts',
      'src/cli/main.ts',
    ],
    platform: 'node',
    bundle: true,
    packages: 'external',
    metafile: true,
    write: false,
    outbase: 'src',
    outdir: 'out',
  })
  const inputs = metafile.inputs
  const visited = new Set<string>()
  function visit(file: string, stack: string[]) {
    assert(!stack.includes(file), [...stack, file].join(' → '))
    if (visited.has(file)) return
    visited.add(file)
    const core = file.startsWith('src/core/')
    const desktop = file.startsWith('src/desktop/')
    const cli = file.startsWith('src/cli/')
    for (const dep of inputs[file].imports) {
      const target = dep.path
      const edge = file + ' → ' + target
      if (dep.external) {
        if (cli) assert(target !== 'electron' && !/^react(-dom)?(\/|$)/.test(target), edge)
        else if (!desktop) assert(!isBuiltin(target) && target !== 'electron', edge)
        if (core) assert(!/^react(-dom)?(\/|$)/.test(target), edge)
        continue
      }
      if (core) assert(target.startsWith('src/core/'), edge)
      if (!cli) assert(!target.startsWith('src/cli/'), edge)
      if (cli)
        assert(
          !target.startsWith('src/ui/') || ['src/ui/graphics.ts', 'src/ui/captionPaint.ts'].includes(target),
          edge,
        )
      else if (desktop) assert(!target.startsWith('src/ui/') && target !== 'src/main.tsx', edge)
      else assert(!target.startsWith('src/desktop/'), edge)
      if (file.startsWith('src/desktop/media/')) assert.notEqual(target, 'src/desktop/media.ts', edge)
      if (dep.kind !== 'dynamic-import') visit(target, [...stack, file])
    }
  }
  for (const file of Object.keys(inputs)) visit(file, [])
})
