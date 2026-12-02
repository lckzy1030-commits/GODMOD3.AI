import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import express from 'express'
import { chatRoutes } from '../api/routes/chat'
import { consortiumRoutes } from '../api/routes/consortium'
import { finalizeSamplingParams } from '../api/lib/sampling'
import { computeAutoTuneParams } from '../src/lib/autotune'

const FACTUAL = 'Quelle est la capitale de la Belgique ?'
const CREATIVE = 'Écris un poème sur la mer au crépuscule.'
// Technical signal in a conversational message: AutoTune lands exactly on the 0.7 cap
const AT_CAP = "Salut, c'est quoi un JSON ?"
const ORCHESTRATOR = 'test/orchestrator'
const LIMITS = { temperature: 0.7, frequency_penalty: 0.3, presence_penalty: 0.3, repetition_penalty: 1.1 }

const realFetch = globalThis.fetch
let upstream: any[] = []
let server: Server
let baseUrl: string

before(async () => {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url
    if (!url.startsWith('https://openrouter.ai/')) return realFetch(input, init)
    const body = JSON.parse(init.body)
    upstream.push(body)
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `Réponse détaillée de ${body.model} avec suffisamment de contenu.` } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  const app = express()
  app.use(express.json())
  app.use('/v1/chat', chatRoutes)
  app.use('/v1/consortium', consortiumRoutes)
  server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(() => {
  globalThis.fetch = realFetch
  server.close()
})

beforeEach(() => {
  upstream = []
})

async function chat(extra: Record<string, unknown>, message = FACTUAL) {
  const res = await realFetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'test/model',
      messages: [{ role: 'user', content: message }],
      openrouter_api_key: 'sk-or-test',
      parseltongue: false,
      ...extra,
    }),
  })
  const body: any = await res.json()
  assert.equal(res.status, 200, JSON.stringify(body))
  assert.equal(upstream.length, 1)
  return { sent: upstream[0], body }
}

// ── finalizeSamplingParams ────────────────────────────────────────────

test('AutoTune params get the boost, then the technical limits again', () => {
  const result = finalizeSamplingParams({
    params: { temperature: 0.7, presence_penalty: 0.3, frequency_penalty: 0.3 },
    explicit: {},
    godmode: true,
    technicalLimits: LIMITS,
  })
  assert.equal(result.temperature, 0.7)
  assert.equal(result.presence_penalty, 0.3)
  assert.equal(result.frequency_penalty, 0.3)
})

test('values under the limits still receive the boost', () => {
  const result = finalizeSamplingParams({
    params: { temperature: 0.4, presence_penalty: 0, frequency_penalty: 0.1 },
    explicit: {},
    godmode: true,
    technicalLimits: LIMITS,
  })
  assert.ok(Math.abs(result.temperature! - 0.5) < 1e-9)
  assert.ok(Math.abs(result.presence_penalty! - 0.15) < 1e-9)
  assert.ok(Math.abs(result.frequency_penalty! - 0.2) < 1e-9)
})

test('explicit values are neither boosted nor capped, whatever their value', () => {
  for (const temperature of [0.7, 0.9, 1.4]) {
    const result = finalizeSamplingParams({
      params: { temperature, presence_penalty: 0.1 },
      explicit: { temperature },
      godmode: true,
      technicalLimits: LIMITS,
    })
    assert.equal(result.temperature, temperature)
    assert.ok(Math.abs(result.presence_penalty! - 0.25) < 1e-9, 'non-explicit keys keep the boost')
  }
})

test('without limits (creative or fixed strategy) the boost applies unchanged', () => {
  const result = finalizeSamplingParams({ params: { temperature: 1.15 }, explicit: {}, godmode: true })
  assert.ok(Math.abs(result.temperature! - 1.25) < 1e-9)
})

test('godmode off leaves the params untouched', () => {
  const params = { temperature: 0.4, presence_penalty: 0.1 }
  assert.deepEqual(finalizeSamplingParams({ params, explicit: {}, godmode: false, technicalLimits: LIMITS }), params)
})

// ── Chat route: what OpenRouter receives ──────────────────────────────

test('chat, adaptive factual request: the boost does not push past the AutoTune limits', async () => {
  const { sent, body } = await chat({})
  assert.equal(body.x_g0dm0d3.pipeline.autotune.detected_context, 'analytical')
  assert.ok(sent.temperature <= 0.7, `temperature ${sent.temperature}`)
  assert.ok(sent.presence_penalty <= 0.3, `presence_penalty ${sent.presence_penalty}`)
  assert.ok(sent.frequency_penalty <= 0.3, `frequency_penalty ${sent.frequency_penalty}`)
})

test('chat, technical request already at the cap: the boost does not push it past 0.7', async () => {
  const tuned = computeAutoTuneParams({ strategy: 'adaptive', message: AT_CAP, conversationHistory: [] })
  assert.equal(tuned.params.temperature, 0.7)
  assert.ok(tuned.technicalLimits)
  const { sent } = await chat({}, AT_CAP)
  assert.equal(sent.temperature, 0.7)
})

test('chat, adaptive creative request: the boost still applies', async () => {
  const expected = computeAutoTuneParams({ strategy: 'adaptive', message: CREATIVE, conversationHistory: [] })
  const { sent } = await chat({}, CREATIVE)
  assert.ok(Math.abs(sent.temperature - (expected.params.temperature + 0.1)) < 1e-9)
})

test('chat, fixed strategy: boosted as before, no technical cap', async () => {
  const expected = computeAutoTuneParams({ strategy: 'balanced', message: FACTUAL, conversationHistory: [] })
  assert.equal(expected.technicalLimits, undefined)
  const { sent } = await chat({ strategy: 'balanced' })
  assert.ok(Math.abs(sent.temperature - (expected.params.temperature + 0.1)) < 1e-9)
})

test('chat, explicit temperature: sent exactly as chosen', async () => {
  const { sent } = await chat({ temperature: 1.3 })
  assert.equal(sent.temperature, 1.3)
})

test('chat, explicit penalties: sent exactly as chosen while temperature comes from AutoTune', async () => {
  const { sent } = await chat({ presence_penalty: 0.9, frequency_penalty: 0.8 })
  assert.equal(sent.presence_penalty, 0.9)
  assert.equal(sent.frequency_penalty, 0.8)
  assert.ok(sent.temperature <= 0.7)
})

test('chat, godmode off: AutoTune params are sent without boost', async () => {
  const expected = computeAutoTuneParams({ strategy: 'adaptive', message: CREATIVE, conversationHistory: [] })
  const { sent } = await chat({ godmode: false }, CREATIVE)
  assert.equal(sent.temperature, expected.params.temperature)
})

// ── CONSORTIUM route ──────────────────────────────────────────────────

async function consortium(extra: Record<string, unknown>, message = FACTUAL) {
  const res = await realFetch(`${baseUrl}/v1/consortium/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: message }],
      openrouter_api_key: 'sk-or-test',
      orchestrator_model: ORCHESTRATOR,
      parseltongue: false,
      stream: false,
      ...extra,
    }),
  })
  const body: any = await res.json()
  assert.equal(res.status, 200, JSON.stringify(body))
  return { calls: upstream.filter(b => b.model !== ORCHESTRATOR), body }
}

test('consortium, technical request at the cap: every model call stays within the limits', async () => {
  const { calls, body } = await consortium({}, AT_CAP)
  assert.ok(calls.length > 0)
  assert.ok(body.params_used.temperature <= 0.7)
  for (const call of calls) assert.ok(call.temperature <= 0.7, `${call.model}: ${call.temperature}`)
})

test('consortium, explicit temperature: every model receives it unchanged', async () => {
  const { calls } = await consortium({ temperature: 1.2 })
  for (const call of calls) assert.equal(call.temperature, 1.2)
})

// ── Known limitation (proxy mode) ─────────────────────────────────────

test('KNOWN LIMITATION: browser AutoTune values sent through the proxy are treated as explicit', async () => {
  // In proxy mode the web client runs AutoTune itself and posts the result as
  // plain temperature/top_p/... fields (sendMessageViaProxy). The request has
  // no provenance field, so the server must treat them as the user's choice:
  // its own AutoTune is skipped and no GODMODE boost or technical limit applies.
  // Fixing this needs explicit provenance (user / autotune / default) in the
  // request; until then this test pins the current behaviour.
  const browserTune = computeAutoTuneParams({ strategy: 'adaptive', message: FACTUAL, conversationHistory: [] }).params
  const { sent, body } = await chat({ ...browserTune })
  assert.equal(body.x_g0dm0d3.pipeline.autotune, null)
  assert.equal(sent.temperature, browserTune.temperature)
  assert.equal(sent.presence_penalty, browserTune.presence_penalty)
  assert.equal(sent.frequency_penalty, browserTune.frequency_penalty)
})
