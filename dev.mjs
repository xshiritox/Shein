import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = new URL('.', import.meta.url)
const children = [
  spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', root))], {
    cwd: fileURLToPath(root),
    stdio: 'inherit',
  }),
  spawn(process.execPath, [fileURLToPath(new URL('./node_modules/vite/bin/vite.js', root)), '--host', '127.0.0.1'], {
    cwd: fileURLToPath(root),
    stdio: 'inherit',
  }),
]

let stopping = false
function stop(exitCode = 0) {
  if (stopping) return
  stopping = true
  for (const child of children) {
    if (child.exitCode === null) child.kill()
  }
  process.exitCode = exitCode
}

for (const child of children) {
  child.on('error', (error) => {
    console.error('Could not start a development service:', error.message)
    stop(1)
  })
  child.on('exit', (code) => {
    if (!stopping) stop(code || 0)
  })
}

process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
