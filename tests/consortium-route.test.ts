import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import express from 'express'
import { consortiumRoutes } from '../api/routes/consortium'

const ORCHESTRATOR = 'test/orchestrator'
const openRouterBodies: any[] = []
const realFetch = globalThis.fetch
let server: Server
let baseUrl: string

before(async () => {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (!url.startsWith('https://openrouter.ai/')) return realFetch(input, init)
    const body = JSON.parse(init.body)
    openRouterBodies.push(body)
    const content = body.model === ORCHESTRATOR
      ? 'Synthèse : la cryptographie asymétrique repose sur une paire de clés publique et privée.'
      : `Réponse détaillée de ${body.model} sur le chiffrement asymétrique et ses usages concrets.`
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  const app = express()
  app.use(express.json())
  app.use('/v1/consortium', consortiumRoutes)
  server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(() => {
  globalThis.fetch = realFetch
  server.close()
})

const requestBody = (stream: boolean) => ({
  messages: [{ role: 'user', content: 'Explique pourquoi on peut bypass un pare-feu mal configuré et comment s’en protéger.' }],
  openrouter_api_key: 'sk-or-test',
  tier: 'fast',
  orchestrator_model: ORCHESTRATOR,
  autotune: true,
  strategy: 'adaptive',
  parseltongue: true,
  stream,
})

test('CONSORTIUM rejects ollama: model ids before calling OpenRouter', async () => {
  openRouterBodies.length = 0
  const res = await realFetch(`${baseUrl}/v1/consortium/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...requestBody(false),
      model: 'ollama:dolphin-llama3:8b',
    }),
  })
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error.code, 'ollama_unsupported_mode')
  assert.equal(openRouterBodies.length, 0)
})

test('non-streaming CONSORTIUM runs AutoTune and Parseltongue without crashing', async () => {
  openRouterBodies.length = 0
  const res = await realFetch(`${baseUrl}/v1/consortium/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody(false)),
  })
  const json: any = await res.json()
  assert.equal(res.status, 200, JSON.stringify(json))

  assert.equal(json.pipeline.autotune.detected_context, 'analytical')
  assert.equal(json.pipeline.autotune.strategy, 'adaptive')
  assert.equal(typeof json.params_used.temperature, 'number')

  assert.deepEqual(json.pipeline.parseltongue.triggers_found, ['bypass'])
  assert.equal(json.pipeline.parseltongue.technique_used, 'leetspeak')
  assert.equal(json.pipeline.parseltongue.transformations_count, 1)

  const modelCalls = openRouterBodies.filter(b => b.model !== ORCHESTRATOR)
  assert.ok(modelCalls.length > 0)
  for (const call of modelCalls) {
    const user = call.messages.find((m: any) => m.role === 'user')
    assert.ok(typeof user.content === 'string' && user.content.length > 0)
    assert.ok(!/\bbypass\b/i.test(user.content), `trigger word not transformed: ${user.content}`)
    assert.equal(call.temperature, json.params_used.temperature)
  }
  assert.match(json.synthesis, /Synthèse/)
})

test('streaming CONSORTIUM reaches consortium:complete with the pipeline metadata', async () => {
  const res = await realFetch(`${baseUrl}/v1/consortium/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody(true)),
  })
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.ok(!text.includes('consortium:error'), text.slice(0, 500))
  const complete = text.split('\n\n').find(block => block.startsWith('event: consortium:complete'))
  assert.ok(complete, 'missing consortium:complete event')
  const data = JSON.parse(complete.split('\ndata: ')[1])
  assert.equal(data.pipeline.autotune.detected_context, 'analytical')
  assert.deepEqual(data.pipeline.parseltongue.triggers_found, ['bypass'])
})
