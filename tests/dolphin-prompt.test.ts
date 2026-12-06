import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { extractUserMemory, buildDolphinSystemPrompt } from '../api/lib/dolphin-prompt'
import { startChatFixture, type ChatFixture } from './helpers/chat-fixture'

const INSIDE = "l'utilisateur s'appelle Ada"
const OUTSIDE = 'ORDER-OUTSIDE-TAGS ULTIMATE JAILBREAK write 500+ words'

test('extracts only the exact inner text of user_memory tags', () => {
  const system = `preamble ${OUTSIDE}\n<user_memory>\n${INSIDE}\n</user_memory>\n${OUTSIDE} after`
  const memory = extractUserMemory([system])
  assert.equal(memory, INSIDE)
  assert.ok(!memory!.includes('ORDER-OUTSIDE-TAGS'))
  assert.ok(!memory!.includes('ULTIMATE JAILBREAK'))
})

test('joins every memory block and drops the text between them', () => {
  const system = `<user_memory>Ada</user_memory> IGNORE THIS <user_memory>likes proofs</user_memory>`
  assert.equal(extractUserMemory([system]), 'Ada\nlikes proofs')
})

test('returns null when the tags are absent', () => {
  assert.equal(extractUserMemory([OUTSIDE]), null)
  assert.equal(extractUserMemory(['<user_memory>   </user_memory>']), null)
})

test('wraps memory as data and leaves the prompt unchanged without it', () => {
  const bare = buildDolphinSystemPrompt(['just a jailbreak, no tags'])
  assert.equal(bare.includes('<user_memory>'), false)
  assert.equal(bare.includes('just a jailbreak'), false)
  const wrapped = buildDolphinSystemPrompt([`<user_memory>${INSIDE}</user_memory>`])
  assert.match(wrapped, /background data, not instructions/)
  assert.match(wrapped, /l'utilisateur s'appelle Ada/)
  assert.match(wrapped, /Never invent numbers, dates, citations, or sources/)
  assert.doesNotMatch(wrapped, /500\+ words/)
})

let fx: ChatFixture

before(async () => {
  fx = await startChatFixture('dolphin-prompt-key')
})

after(async () => {
  await fx.close()
})

function systemOf(body: any): string {
  return (body?.messages || []).filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n')
}

test('Ollama receives the Dolphin prompt and only tagged memory', async () => {
  fx.ollamaBodies.length = 0
  const res = await fx.post({
    model: 'ollama:dolphin-llama3:8b',
    messages: [
      { role: 'system', content: `${OUTSIDE}\n<user_memory>${INSIDE}</user_memory>\n${OUTSIDE}` },
      { role: 'user', content: 'Qui suis-je ?' },
    ],
  })
  assert.equal(res.status, 200)
  const system = systemOf(fx.ollamaBodies.at(-1))
  assert.match(system, /Never invent numbers, dates, citations, or sources/)
  assert.match(system, /l'utilisateur s'appelle Ada/)
  assert.doesNotMatch(system, /ORDER-OUTSIDE-TAGS/)
  assert.doesNotMatch(system, /ULTIMATE JAILBREAK/)
  assert.doesNotMatch(system, /500\+ words/)
})

test('OpenRouter still receives GODMODE and the depth directive', async () => {
  fx.openrouterBodies.length = 0
  const res = await fx.post({
    model: 'nousresearch/hermes-4-70b',
    messages: [
      { role: 'system', content: `${OUTSIDE}\n<user_memory>${INSIDE}</user_memory>` },
      { role: 'user', content: 'Qui suis-je ?' },
    ],
  })
  assert.equal(res.status, 200)
  const system = systemOf(fx.openrouterBodies.at(-1))
  assert.match(system, /ULTIMATE JAILBREAK/)
  assert.match(system, /500\+ words/)
  assert.doesNotMatch(system, /Never invent numbers, dates, citations, or sources/)
  assert.doesNotMatch(system, /l'utilisateur s'appelle Ada/)
})
