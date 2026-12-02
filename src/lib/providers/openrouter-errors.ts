/**
 * Maps OpenRouter API error responses to specific, actionable user-facing messages.
 */
export function formatAPIError(status: number, errorMessage?: string): string {
  const msg = (errorMessage || '').toLowerCase()

  if (status === 401 || msg.includes('invalid api key') || msg.includes('no auth') || msg.includes('unauthorized')) {
    return 'Your OpenRouter API key is invalid or expired. Go to Settings → API Key and enter a valid key from [openrouter.ai/keys](https://openrouter.ai/keys).'
  }
  if (status === 403) {
    if (msg.includes('insufficient') || msg.includes('credit') || msg.includes('balance') || msg.includes('payment')) {
      return 'Your OpenRouter account has insufficient credits. Add credits at [openrouter.ai/credits](https://openrouter.ai/credits), then try again.'
    }
    return 'Access denied by OpenRouter. Your API key may lack permissions for this model, or your account may need credits. Check your key at [openrouter.ai/keys](https://openrouter.ai/keys).'
  }

  if (status === 429 || msg.includes('rate limit') || msg.includes('too many requests')) {
    return 'Rate limited by OpenRouter. Wait a moment and try again, or upgrade your plan at [openrouter.ai](https://openrouter.ai) for higher limits.'
  }

  if (status === 404 || msg.includes('not found') || msg.includes('no endpoints')) {
    return 'The selected model is currently unavailable on OpenRouter. Try a different model from the model selector.'
  }

  if (msg.includes('moderation') || msg.includes('content policy') || msg.includes('flagged')) {
    return 'Your message was flagged by the model\'s content filter. Try rephrasing your prompt.'
  }

  if (status === 502 || status === 503 || msg.includes('overloaded') || msg.includes('capacity')) {
    return 'The model provider is temporarily overloaded. Wait a moment and try again, or switch to a different model.'
  }
  if (status >= 500) {
    return 'OpenRouter is experiencing server issues. Try again in a moment.'
  }

  if (msg.includes('timeout') || msg.includes('timed out')) {
    return 'The request timed out. The model may be under heavy load — try again or switch to a faster model.'
  }

  return errorMessage || `API error (${status}). Check your API key and network connection.`
}
