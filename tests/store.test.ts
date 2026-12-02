import { memoryStorage as memory } from './helpers/memory-storage'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { useStore, selectCurrentConversation } from '../src/store/index'
import { buildChatMessages } from '../src/lib/chat-messages'

beforeEach(() => {
  useStore.getState().clearConversations()
  useStore.getState().setPreferredProvider('openrouter')
  useStore.getState().setDefaultModel('anthropic/claude-opus-4.6')
})

test('a new conversation is immediately the current conversation', () => {
  const id = useStore.getState().createConversation()
  const current = selectCurrentConversation(useStore.getState())
  assert.ok(current, 'current conversation must not be null after createConversation')
  assert.equal(current.id, id)
})

test('the current conversation reflects messages added after creation', () => {
  const id = useStore.getState().createConversation()
  useStore.getState().addMessage(id, { role: 'user', content: 'premier message' })
  useStore.getState().addMessage(id, { role: 'assistant', content: 'première réponse' })
  const current = selectCurrentConversation(useStore.getState())
  assert.deepEqual(current?.messages.map(m => m.content), ['premier message', 'première réponse'])
})

test('switching conversations changes the current conversation', () => {
  const first = useStore.getState().createConversation()
  const second = useStore.getState().createConversation()
  assert.equal(selectCurrentConversation(useStore.getState())?.id, second)
  useStore.getState().selectConversation(first)
  assert.equal(selectCurrentConversation(useStore.getState())?.id, first)
})

test('subscribers are notified with the new current conversation', () => {
  const seen: Array<string | null> = []
  const unsubscribe = useStore.subscribe(state => {
    seen.push(selectCurrentConversation(state)?.id ?? null)
  })
  const id = useStore.getState().createConversation()
  unsubscribe()
  assert.equal(seen.at(-1), id)
})

test('the current conversation is available after rehydration from storage', async () => {
  const id = useStore.getState().createConversation()
  useStore.getState().addMessage(id, { role: 'user', content: 'persisté' })
  const persisted = memory.get('g0dm0d3-storage')
  assert.ok(persisted)

  useStore.setState({ conversations: [], currentConversationId: null })
  assert.equal(selectCurrentConversation(useStore.getState()), null)

  memory.set('g0dm0d3-storage', persisted)
  await useStore.persist.rehydrate()
  const current = selectCurrentConversation(useStore.getState())
  assert.equal(current?.id, id)
  assert.equal(current?.messages[0].content, 'persisté')
})

test('the model receives the prior turns of the current conversation, in order', () => {
  const other = useStore.getState().createConversation()
  useStore.getState().addMessage(other, { role: 'user', content: 'autre conversation' })

  const id = useStore.getState().createConversation()
  useStore.getState().addMessage(id, { role: 'user', content: 'Q1' })
  useStore.getState().addMessage(id, { role: 'assistant', content: 'R1' })

  const snapshot = selectCurrentConversation(useStore.getState())
  useStore.getState().addMessage(id, { role: 'user', content: 'Q2' })

  const messages = buildChatMessages({
    systemPrompt: 'SYSTEM',
    history: snapshot?.messages ?? [],
    userMessage: 'Q2',
  })
  assert.deepEqual(messages, [
    { role: 'system', content: 'SYSTEM' },
    { role: 'user', content: 'Q1' },
    { role: 'assistant', content: 'R1' },
    { role: 'user', content: 'Q2' },
  ])
})

test('preferredProvider changes defaultModel for new chats only', () => {
  const existing = useStore.getState().createConversation()
  assert.equal(selectCurrentConversation(useStore.getState())?.model, 'anthropic/claude-opus-4.6')
  useStore.getState().setPreferredProvider('ollama')
  assert.equal(useStore.getState().conversations.find(c => c.id === existing)?.model, 'anthropic/claude-opus-4.6')
  const next = useStore.getState().createConversation()
  assert.equal(selectCurrentConversation(useStore.getState())?.id, next)
  assert.equal(selectCurrentConversation(useStore.getState())?.model, 'ollama:dolphin-llama3:8b')
})

test('setConversationModel updates only that conversation', () => {
  const a = useStore.getState().createConversation()
  const b = useStore.getState().createConversation()
  useStore.getState().setConversationModel(b, 'ollama:llama3')
  assert.equal(useStore.getState().conversations.find(c => c.id === a)?.model, 'anthropic/claude-opus-4.6')
  assert.equal(useStore.getState().conversations.find(c => c.id === b)?.model, 'ollama:llama3')
})

test('buildChatMessages omits an empty system prompt', () => {
  assert.deepEqual(
    buildChatMessages({ systemPrompt: '', history: [], userMessage: 'hello' }),
    [{ role: 'user', content: 'hello' }],
  )
})
