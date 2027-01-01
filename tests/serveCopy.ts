import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Runs the local server from a temporary folder, so a test can replace the files it serves. */
export async function serveCopy(fill: (dist: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'wireapex-'))
  const dist = join(dir, 'dist')
  const script = join(dir, 'scripts', 'serve.mjs')
  mkdirSync(join(dir, 'scripts'))
  mkdirSync(dist)
  copyFileSync(fileURLToPath(new URL('../scripts/serve.mjs', import.meta.url)), script)
  fill(dist)
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address() as AddressInfo
  probe.close()
  await once(probe, 'close')
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, BWL_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const stopped = once(child, 'exit')
  // It prints its address as soon as it listens.
  await Promise.race([
    once(child.stdout, 'data'),
    stopped.then(() => Promise.reject(Error('serve.mjs stopped early'))),
  ])
  return {
    dir,
    dist,
    port,
    url: `http://127.0.0.1:${port}/`,
    stop: async () => {
      child.kill()
      await stopped
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
