export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/**
 * Build the message array sent to the model: optional system prompt,
 * the prior turns of the conversation, then the new user message.
 * `history` must not already contain the new user message.
 */
export function buildChatMessages(options: {
  systemPrompt: string
  history: ReadonlyArray<{ role: string; content: string }>
  userMessage: string
}): ChatMessage[] {
  const { systemPrompt, history, userMessage } = options
  return [
    ...(systemPrompt ? [{ role: 'system' as const, content: systemPrompt }] : []),
    ...history.map(m => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    })),
    { role: 'user' as const, content: userMessage },
  ]
}
