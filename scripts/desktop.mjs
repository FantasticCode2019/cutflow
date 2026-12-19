import './build-cli.mjs'
import { build } from 'esbuild'
await build({
  entryPoints: ['src/desktop/main.ts', 'src/desktop/preload.ts'],
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  external: ['electron'],
  format: 'cjs',
  platform: 'node',
  target: 'node22',
})
import { Resvg } from '@resvg/resvg-js'
import { readFile, writeFile } from 'node:fs/promises'
const icon = new Resvg(await readFile('build/icon.svg'))
await writeFile('build/icon.png', icon.render().asPng())
