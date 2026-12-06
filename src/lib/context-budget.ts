/**
 * Context window for local Dolphin.
 * Token estimates use the same chars/4 rule as the API usage field.
 * OpenRouter history is not trimmed and keeps error placeholders.
 */

export const STOPPED_PLACEHOLDER = '_[Response stopped by user]_'

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/** Assistant turns that must not be sent back to Dolphin as normal replies. */
export function isAssistantReplayable(content: string): boolean {
  const text = content.trim()
  if (text === STOPPED_PLACEHOLDER) return false
  if (text.startsWith('**Error:**')) return false
  return true
}

export function historyForProvider<T extends { role: string; content: string }>(
  history: T[],
  provider: 'ollama' | 'openrouter',
): T[] {
  if (provider !== 'ollama') return history
  return history.filter(message => message.role !== 'assistant' || isAssistantReplayable(message.content))
}

export interface BudgetMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export type FitResult =
  | { ok: true; messages: BudgetMessage[] }
  | {
      ok: false
      code: 'context_budget_exceeded'
      lastUserTokens: number
      budget: number
    }

/**
 * Keep the system prompt and the latest user message.
 * Drop the oldest dialogue turns until the rest fits in num_ctx - num_predict.
 * If the latest user message itself does not fit, return an error and do not shorten it.
 */
export function fitOllamaContext(options: {
  messages: BudgetMessage[]
  numCtx: number
  numPredict: number
}): FitResult {
  const system = options.messages.filter(message => message.role === 'system')
  const dialogue = options.messages.filter(message =>
    message.role !== 'system' && (message.role !== 'assistant' || isAssistantReplayable(message.content)),
  )

  const systemTokens = system.reduce((sum, message) => sum + estimateTokens(message.content), 0)
  const budget = options.numCtx - options.numPredict - systemTokens

  let lastUser = -1
  for (let i = dialogue.length - 1; i >= 0; i--) {
    if (dialogue[i].role === 'user') {
      lastUser = i
      break
    }
  }

  if (lastUser < 0) {
    return { ok: true, messages: [...system, ...takeSuffix(dialogue, budget)] }
  }

  const lastUserTokens = estimateTokens(dialogue[lastUser].content)
  if (lastUserTokens > budget) {
    return { ok: false, code: 'context_budget_exceeded', lastUserTokens, budget }
  }

  const tail = dialogue.slice(lastUser)
  let keptTail = tail.slice()
  let used = keptTail.reduce((sum, message) => sum + estimateTokens(message.content), 0)
  while (keptTail.length > 1 && used > budget) {
    const dropped = keptTail.pop()
    used -= estimateTokens(dropped?.content || '')
  }

  let start = lastUser
  while (start > 0) {
    const cost = estimateTokens(dialogue[start - 1].content)
    if (used + cost > budget) break
    start -= 1
    used += cost
  }

  return {
    ok: true,
    messages: [...system, ...dialogue.slice(start, lastUser), ...keptTail],
  }
}

function takeSuffix(messages: BudgetMessage[], budget: number): BudgetMessage[] {
  const kept: BudgetMessage[] = []
  let used = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const cost = estimateTokens(messages[i].content)
    if (used + cost > budget) break
    kept.unshift(messages[i])
    used += cost
  }
  return kept
}
