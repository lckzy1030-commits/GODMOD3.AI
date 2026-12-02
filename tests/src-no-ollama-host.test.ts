import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (/\.(ts|tsx|js|jsx)$/.test(name)) out.push(p)
  }
  return out
}

test('the browser bundle never mentions 11434 or OLLAMA_HOST', () => {
  const root = join(process.cwd(), 'src')
  const hits: string[] = []
  for (const file of walk(root)) {
    const text = readFileSync(file, 'utf8')
    if (text.includes('11434') || text.includes('OLLAMA_HOST')) hits.push(file)
  }
  assert.deepEqual(hits, [])
})

test('src/ never imports the Ollama server provider', () => {
  const root = join(process.cwd(), 'src')
  const hits: string[] = []
  for (const file of walk(root)) {
    const text = readFileSync(file, 'utf8')
    if (text.includes('providers/ollama') || text.includes('api/lib/server-router')) hits.push(file)
  }
  assert.deepEqual(hits, [])
})
