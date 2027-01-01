import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { serveCopy } from './serveCopy'

let app: Awaited<ReturnType<typeof serveCopy>>
/** Sends the path exactly as written. `fetch` would tidy up `..` first. */
const get = (path: string) =>
  new Promise<{ status?: number; type?: string; body: string }>((resolve, reject) => {
    request({ host: '127.0.0.1', port: app.port, path }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (text) => (body += text))
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }))
    })
      .on('error', reject)
      .end()
  })
const build = (dist: string, version: string) => {
  mkdirSync(join(dist, 'assets'), { recursive: true })
  writeFileSync(join(dist, 'index.html'), `version ${version}`)
  writeFileSync(join(dist, 'assets', `index-${version}.js`), `// ${version}`)
}
beforeEach(async () => {
  app = await serveCopy((dist) => build(dist, 'one'))
})
afterEach(() => app.stop())

describe('local server', () => {
  it('serves a new version without a restart', async () => {
    expect(await get('/')).toMatchObject({ status: 200, body: 'version one' })
    expect(await get('/assets/index-one.js')).toMatchObject({ status: 200, body: '// one' })
    expect((await get('/assets/index-two.js')).status).toBe(404)

    rmSync(app.dist, { recursive: true })
    // Halfway through an update nothing is there. The server has to survive that.
    expect((await get('/')).status).toBe(404)
    expect((await get('/assets/index-two.js')).status).toBe(404)

    build(app.dist, 'two')
    expect(await get('/?source=pwa')).toMatchObject({ status: 200, body: 'version two' })
    expect(await get('/assets/index-two.js')).toMatchObject({
      status: 200,
      type: 'text/javascript; charset=utf-8',
      body: '// two',
    })
    expect((await get('/assets/index-one.js')).status).toBe(404)
  })

  it('never serves anything but the built files, also after looking again', async () => {
    writeFileSync(join(app.dir, 'secret.txt'), 'secret')
    writeFileSync(join(app.dist, '.secret.txt'), 'secret')
    writeFileSync(join(app.dist, 'secret.env'), 'secret')
    mkdirSync(join(app.dist, '.git'))
    writeFileSync(join(app.dist, '.git', 'secret.txt'), 'secret')
    symlinkSync(join(app.dir, 'secret.txt'), join(app.dist, 'link.txt'))
    symlinkSync(app.dir, join(app.dist, 'folder'))
    for (const path of [
      '/.secret.txt',
      '/secret.env',
      '/.git/secret.txt',
      '/link.txt',
      '/folder/secret.txt',
      '/secret.txt',
      '/../secret.txt',
      '/assets/../../secret.txt',
      '/..%2fsecret.txt',
      '//secret.txt',
      join(app.dir, 'secret.txt'),
      '/scripts/serve.mjs',
      '/assets',
      '/assets/',
    ]) {
      const answer = await get(path)
      expect(answer.status, path).toBe(404)
      expect(answer.body, path).toBe('')
    }
    renameSync(join(app.dir, 'secret.txt'), join(app.dist, 'open.txt'))
    expect(await get('/open.txt')).toMatchObject({ status: 200, body: 'secret' })
  })
})
