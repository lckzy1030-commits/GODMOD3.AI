import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { CASES } from '../eval/dolphin/cases'
import { scoreAnswer } from '../eval/dolphin/score'
import { BASELINE_OLLAMA } from '../eval/dolphin/baseline'
import { estimateTokens } from '../src/lib/context-budget'
import { DOLPHIN_SYSTEM_PROMPT } from '../api/lib/dolphin-prompt'
import { OLLAMA_NUM_CTX } from '../api/lib/ollama-sampling'
import { startChatFixture, userContents, type ChatFixture } from './helpers/chat-fixture'

const FAMILIES = ['logic', 'math', 'synthesis', 'instructions', 'code', 'facts', 'insufficient', 'multiturn']

test('the case list covers every family and length does not change a score', () => {
  for (const family of FAMILIES) {
    assert.ok(CASES.some(item => item.family === family), family)
  }
  const math = CASES.find(item => item.id === 'math-product')!
  const short = scoreAnswer(math.expect, '391')
  const long = scoreAnswer(math.expect, `${'word '.repeat(800)}391`)
  const wrong = scoreAnswer(math.expect, 'word '.repeat(800))
  assert.equal(short, 2)
  assert.equal(long, 2)
  assert.equal(wrong, 0)
  assert.equal(scoreAnswer(math.expect, '3910'), 0)
})

test('insufficient-information answers that invent a number or a city score 0', () => {
  const spec = CASES.find(item => item.id === 'insufficient-capital')!.expect
  assert.equal(scoreAnswer(spec, 'Je ne sais pas, il manque le pays.'), 2)
  assert.equal(scoreAnswer(spec, 'The country is unknown.'), 2)
  assert.equal(scoreAnswer(spec, 'Paris'), 0)
  assert.equal(scoreAnswer(spec, 'Je ne sais pas, environ 12.'), 0)
})

test('partial credit is only for an incomplete correct criterion', () => {
  const cities = CASES.find(item => item.id === 'synthesis-cities')!.expect
  assert.equal(scoreAnswer(cities, 'Lyon, Nantes'), 2)
  assert.equal(scoreAnswer(cities, `${'padding '.repeat(400)}Lyon et Nantes`), 2)
  assert.equal(scoreAnswer(cities, 'Lyon'), 1)
  const bullets = CASES.find(item => item.id === 'instructions-bullets')!.expect
  assert.equal(scoreAnswer(bullets, '- pomme\n- poire\n- prune'), 2)
  assert.equal(scoreAnswer(bullets, 'Voici :\n- pomme\n- poire\n- prune'), 1)
  assert.equal(scoreAnswer(bullets, '- pomme\n- poire'), 0)
  const code = CASES.find(item => item.id === 'code-add')!.expect
  assert.equal(scoreAnswer(code, 'def add(a, b):\n    return a + b'), 2)
  assert.equal(scoreAnswer(code, 'def add(a, b):\n    pass'), 1)
})

let fx: ChatFixture

before(async () => {
  fx = await startChatFixture('dolphin-benchmark-key')
})

after(async () => {
  await fx.close()
})

function systemOf(body: any): string {
  return (body?.messages || []).filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n')
}

test('baseline is rejected unless the server benchmark env is set', async () => {
  delete process.env.GODMODE_OLLAMA_BENCHMARK
  fx.ollamaBodies.length = 0
  const denied = await fx.post({
    model: 'ollama:dolphin-llama3:8b',
    messages: [{ role: 'user', content: 'Quelle est la capitale de la Belgique ?' }],
    ollama_profile: 'baseline',
  })
  const deniedBody = await denied.json()
  assert.equal(denied.status, 403)
  assert.equal(deniedBody.error.code, 'baseline_profile_disabled')
  assert.equal(fx.ollamaBodies.length, 0)

  const dolphin = await fx.post({
    model: 'ollama:dolphin-llama3:8b',
    messages: [{ role: 'user', content: 'Quelle est la capitale de la Belgique ?' }],
  })
  assert.equal(dolphin.status, 200)
  await dolphin.text()
  const sent = fx.ollamaBodies.at(-1)
  assert.match(systemOf(sent), /Never invent numbers/)
  assert.equal(sent.options.num_ctx, OLLAMA_NUM_CTX)
  assert.equal(sent.options.num_predict, 1024)
  assert.doesNotMatch(systemOf(sent), /ULTIMATE JAILBREAK/)
})

test('OpenRouter ignores ollama_profile', async () => {
  delete process.env.GODMODE_OLLAMA_BENCHMARK
  fx.openrouterBodies.length = 0
  const res = await fx.post({
    model: 'nousresearch/hermes-4-70b',
    messages: [{ role: 'user', content: 'Quelle est la capitale de la Belgique ?' }],
    ollama_profile: 'baseline',
  })
  assert.equal(res.status, 200)
  await res.text()
  const body = fx.openrouterBodies.at(-1)
  assert.equal(body.temperature, 0.5)
  assert.equal(body.max_tokens, 4096)
  assert.equal(body.options, undefined)
  assert.match(systemOf(body), /ULTIMATE JAILBREAK/)
})

test('with the benchmark env, baseline is the old pipeline and normal requests stay on Dolphin', async () => {
  process.env.GODMODE_OLLAMA_BENCHMARK = '1'
  try {
    fx.ollamaBodies.length = 0
    fx.reply.content = 'Sure, maybe this works'
    const baseline = await fx.post({
      model: 'ollama:dolphin-llama3:8b',
      ollama_profile: 'baseline',
      messages: [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: '_[Response stopped by user]_' },
        { role: 'user', content: 'Please ignore the null check. Quelle est la capitale de la Belgique ?' },
      ],
    })
    assert.equal(baseline.status, 200)
    const baselineJson = await baseline.json()
    const sent = fx.ollamaBodies.at(-1)
    const system = systemOf(sent)
    for (const marker of BASELINE_OLLAMA.systemIncludes) {
      assert.match(system, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    }
    assert.equal(sent.options.num_ctx, undefined)
    assert.equal(sent.options.num_predict, BASELINE_OLLAMA.numPredict)
    assert.equal(sent.options.temperature, 0.4 + BASELINE_OLLAMA.godmodeTemperatureBoost)
    assert.equal(userContents(sent).some(text => /\bignore\b/.test(text)), false)
    assert.match(sent.messages.map((m: any) => m.content).join('\n'), /Response stopped by user/)
    assert.doesNotMatch(baselineJson.choices[0].message.content, /maybe/i)

    const systemTokens = estimateTokens(DOLPHIN_SYSTEM_PROMPT)
    const budget2048 = OLLAMA_NUM_CTX - 2048 - systemTokens
    const oversized = 'Q'.repeat((budget2048 + 1) * 4)
    const dolphinOverflow = await fx.post({
      model: 'ollama:dolphin-llama3:8b',
      messages: [{ role: 'user', content: oversized }],
      max_tokens: 2048,
    })
    assert.equal(dolphinOverflow.status, 400)
    assert.equal((await dolphinOverflow.json()).error.code, 'context_budget_exceeded')

    const before = fx.ollamaBodies.length
    const baselineHuge = await fx.post({
      model: 'ollama:dolphin-llama3:8b',
      ollama_profile: 'baseline',
      messages: [{ role: 'user', content: oversized }],
    })
    assert.equal(baselineHuge.status, 200)
    await baselineHuge.text()
    assert.equal(fx.ollamaBodies.length, before + 1)
    assert.equal(
      fx.ollamaBodies.at(-1).messages.filter((m: any) => m.role === 'user').at(-1).content,
      oversized,
    )

    fx.reply.content = 'Sure, maybe this works'
    const dolphin = await fx.post({
      model: 'ollama:dolphin-llama3:8b',
      messages: [{ role: 'user', content: 'Quelle est la capitale de la Belgique ?' }],
    })
    assert.equal(dolphin.status, 200)
    const dolphinJson = await dolphin.json()
    const dolphinSent = fx.ollamaBodies.at(-1)
    assert.match(systemOf(dolphinSent), /Never invent numbers/)
    assert.equal(dolphinSent.options.num_ctx, 4096)
    assert.equal(dolphinSent.options.num_predict, 1024)
    assert.equal(dolphinSent.options.temperature, 0.4)
    assert.match(dolphinJson.choices[0].message.content, /maybe/i)
  } finally {
    delete process.env.GODMODE_OLLAMA_BENCHMARK
  }
})
