/**
 * Live Dolphin vs baseline benchmark.
 * If Ollama is not reachable, this process exits without writing a score.
 * It does not invent results.
 */
import { CASES, type BenchCase } from './cases'
import { scoreAnswer } from './score'
import { BASELINE_OLLAMA } from './baseline'

const host = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/$/, '')
const api = process.env.BENCH_API_URL?.replace(/\/$/, '')
const model = process.env.BENCH_OLLAMA_MODEL || 'ollama:dolphin-llama3:8b'

function fail(message: string): never {
  console.error(message)
  console.error('No quality score was produced.')
  process.exit(2)
}

async function ollamaReachable(): Promise<void> {
  try {
    const res = await fetch(`${host}/api/tags`)
    if (!res.ok) fail(`Ollama is not reachable at ${host} (HTTP ${res.status}).`)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    fail(`Ollama is not reachable at ${host} (${detail}).`)
  }
}

async function ask(benchCase: BenchCase, profile: 'dolphin' | 'baseline'): Promise<string> {
  const res = await fetch(`${api}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.BENCH_API_KEY ? { Authorization: `Bearer ${process.env.BENCH_API_KEY}` } : {}),
    },
    body: JSON.stringify({
      model,
      messages: benchCase.messages,
      stream: false,
      ...(profile === 'baseline' ? { ollama_profile: 'baseline' } : {}),
    }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`${profile} ${benchCase.id} HTTP ${res.status} ${text.slice(0, 200)}`)
  }
  const json = await res.json() as { choices?: { message?: { content?: string } }[] }
  return json.choices?.[0]?.message?.content || ''
}

async function runProfile(profile: 'dolphin' | 'baseline') {
  const rows: { id: string; family: string; score: 0 | 1 | 2 }[] = []
  for (const benchCase of CASES) {
    const answer = await ask(benchCase, profile)
    rows.push({
      id: benchCase.id,
      family: benchCase.family,
      score: scoreAnswer(benchCase.expect, answer),
    })
  }
  const total = rows.reduce((sum, row) => sum + row.score, 0)
  const max = rows.length * 2
  console.log(`\n${profile}: ${total}/${max}`)
  for (const row of rows) console.log(`  ${row.score}  ${row.family}  ${row.id}`)
  return { total, max }
}

async function main() {
  await ollamaReachable()
  if (!api) {
    fail('Set BENCH_API_URL to a running GODMOD3 API. This script does not score answers locally.')
  }

  await runProfile('dolphin')

  try {
    await runProfile('baseline')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message.includes('baseline_profile_disabled') || message.includes('HTTP 403')) {
      console.error(`\nBaseline was not run. Start the API with ${BASELINE_OLLAMA.env}=1 to compare against the frozen pipeline (GODMODE prompt, parseltongue on, num_predict ${BASELINE_OLLAMA.numPredict}, no num_ctx).`)
      return
    }
    fail(`Baseline request failed: ${message}`)
  }
}

main().catch(err => {
  fail(err instanceof Error ? err.message : String(err))
})
