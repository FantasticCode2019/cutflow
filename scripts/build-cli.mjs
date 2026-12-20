import { build } from 'esbuild'
import { chmod } from 'node:fs/promises'
await build({
  entryPoints: ['src/cli/main.ts'],
  outfile: 'dist/cli.cjs',
  platform: 'node',
  define: { 'import.meta.dirname': '__dirname' },
  format: 'cjs',
  bundle: true,
  target: 'node22',
  external: ['@napi-rs/canvas'],
})
await chmod('dist/cli.cjs', 0o755)
