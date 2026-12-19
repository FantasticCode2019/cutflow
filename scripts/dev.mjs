import './desktop.mjs'
import { spawn } from 'node:child_process'
import { createServer } from 'vite'
import electron from 'electron'
const vite = await createServer()
await vite.listen()
const app = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, CUTFLOW_DEV: '1' } })
app.on('exit', async (code) => {
  await vite.close()
  process.exitCode = code ?? 0
})
