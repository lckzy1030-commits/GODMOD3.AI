import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp } from '../api/app'

// The exact command Docker runs, read from the Dockerfile's exec-form HEALTHCHECK.
function healthcheckCommand(): string[] {
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8').replace(/\\\r?\n/g, ' ')
  const line = dockerfile.split(/\r?\n/).find(l => l.startsWith('HEALTHCHECK'))
  assert.ok(line, 'Dockerfile has no HEALTHCHECK')
  const match = line.match(/\bCMD\s+(\[.*\])\s*$/)
  assert.ok(match, `HEALTHCHECK is not in exec form: ${line}`)
  return JSON.parse(match[1])
}

function runHealthcheck(port: number | undefined): Promise<number> {
  const [cmd, ...args] = healthcheckCommand()
  const env = { ...process.env }
  if (port === undefined) delete env.PORT
  else env.PORT = String(port)
  return new Promise(resolve => {
    execFile(cmd === 'node' ? process.execPath : cmd, args, { env, timeout: 10_000 }, err => {
      resolve(err ? (typeof err.code === 'number' ? err.code : 1) : 0)
    })
  })
}

const servers: Server[] = []
async function listen(server: Server): Promise<number> {
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  return (server.address() as AddressInfo).port
}

after(() => {
  for (const s of servers) s.close()
})

test('the healthcheck uses only node (no curl/wget, absent from node:20-slim)', () => {
  const [cmd] = healthcheckCommand()
  assert.equal(cmd, 'node')
})

test('healthy API on the configured PORT: exit 0', async () => {
  const port = await listen(createServer(createApp()))
  assert.equal(await runHealthcheck(port), 0)
})

test('nothing listening on PORT: exit 1', async () => {
  const probe = createServer()
  const port = await listen(probe)
  probe.close()
  assert.equal(await runHealthcheck(port), 1)
})

test('HTTP error from /v1/health: exit 1', async () => {
  const port = await listen(createServer((_req, res) => { res.writeHead(500); res.end('{"status":"ok"}') }))
  assert.equal(await runHealthcheck(port), 1)
})

test('200 without status "ok": exit 1', async () => {
  const port = await listen(createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"status":"degraded"}')
  }))
  assert.equal(await runHealthcheck(port), 1)
})

test('it queries /v1/health specifically', async () => {
  const paths: string[] = []
  const port = await listen(createServer((req, res) => {
    paths.push(req.url || '')
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"status":"ok"}')
  }))
  assert.equal(await runHealthcheck(port), 0)
  assert.deepEqual(paths, ['/v1/health'])
})
