/**
 * OpenAI chat.completion.chunk SSE as consumed by the browser.
 * The API rewrites Ollama NDJSON into this shape; the client never parses NDJSON.
 */

export type OpenAISseEvent =
  | { kind: 'done' }
  | { kind: 'chunk'; json: any }

export function parseOpenAISseLine(line: string): OpenAISseEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  if (trimmed === 'data: [DONE]') return { kind: 'done' }
  if (!trimmed.startsWith('data: ')) return null
  try {
    return { kind: 'chunk', json: JSON.parse(trimmed.slice(6)) }
  } catch {
    return null
  }
}

export function sseDeltaContent(json: any): string {
  return typeof json?.choices?.[0]?.delta?.content === 'string'
    ? json.choices[0].delta.content
    : ''
}

export function sseStreamError(json: any): string | null {
  const err = json?.x_g0dm0d3?.error
  if (!err) return null
  return typeof err === 'string' ? err : String(err.message || err)
}

/** Concatenate OpenAI SSE (including split TCP chunks) into assistant text. */
export async function readOpenAISseContent(
  body: ReadableStream<Uint8Array> | null,
): Promise<string> {
  if (!body) throw new Error('No response body')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) {
        const ev = parseOpenAISseLine(line)
        if (!ev) continue
        if (ev.kind === 'done') return full
        const streamErr = sseStreamError(ev.json)
        if (streamErr) throw new Error(streamErr)
        if (typeof ev.json?.x_g0dm0d3?.final_content === 'string') {
          full = ev.json.x_g0dm0d3.final_content
          continue
        }
        const piece = sseDeltaContent(ev.json)
        if (piece) full += piece
      }
    }
  } finally {
    reader.releaseLock()
  }
  return full
}
