/**
 * Local chat route fixture: a fake Ollama that records /api/chat bodies,
 * and a fetch hook that records OpenRouter bodies. Each test file runs in
 * its own process, so the env and global fetch stay local to that file.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createApp } from '../../api/app'

const realFetch = globalThis.fetch

export interface ChatFixture {
  baseUrl: string
  ollamaBodies: any[]
  openrouterBodies: any[]
  reply: { content: string }
  post: (body: Record<string, unknown>) => Promise<Response>
  close: () => Promise<void>
}

export async function startChatFixture(apiKey = 'ollama-policy-key'): Promise<ChatFixture> {
  const ollamaBodies: any[] = []
  const openrouterBodies: any[] = []
  const reply = { content: 'local-ok' }

  const ollamaServer: Server = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ models: [{ name: 'dolphin-llama3:8b' }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/api/chat') {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c as Buffer))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
        ollamaBodies.push(body)
        const content = reply.content
        if (!body.stream) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ message: { role: 'assistant', content }, done: true }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
        res.end(JSON.stringify({ message: { role: 'assistant', content }, done: true }) + '\n')
      })
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>(resolve => ollamaServer.listen(0, '127.0.0.1', () => resolve()))
  const ollamaPort = (ollamaServer.address() as AddressInfo).port

  const prev = {
    OLLAMA_HOST: process.env.OLLAMA_HOST,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    GODMODE_API_KEY: process.env.GODMODE_API_KEY,
    GODMODE_TIER_KEYS: process.env.GODMODE_TIER_KEYS,
    GODMODE_OLLAMA_BENCHMARK: process.env.GODMODE_OLLAMA_BENCHMARK,
  }

  process.env.OLLAMA_HOST = `http://127.0.0.1:${ollamaPort}`
  process.env.OPENROUTER_API_KEY = 'sk-or-test'
  process.env.GODMODE_API_KEY = apiKey
  process.env.GODMODE_TIER_KEYS = `enterprise:${apiKey}`

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input?.url
    if (String(url).includes('openrouter.ai')) {
      openrouterBodies.push(JSON.parse(String(init?.body || '{}')))
      return new Response(JSON.stringify({
        choices: [{ message: { content: reply.content } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return realFetch(input, init)
  }) as typeof fetch

  const apiServer = createApp().listen(0, '127.0.0.1')
  await new Promise(resolve => apiServer.once('listening', resolve))
  const baseUrl = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`

  return {
    baseUrl,
    ollamaBodies,
    openrouterBodies,
    reply,
    post(body) {
      return realFetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      })
    },
    close() {
      globalThis.fetch = realFetch
      for (const [key, value] of Object.entries(prev)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      return new Promise(resolve => {
        apiServer.close(() => ollamaServer.close(() => resolve()))
      })
    },
  }
}

export function userContents(body: any): string[] {
  return (body?.messages || [])
    .filter((m: any) => m.role === 'user')
    .map((m: any) => String(m.content))
}
