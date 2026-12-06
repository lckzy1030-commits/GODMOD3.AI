/**
 * Correctness scores for the Dolphin benchmark.
 * 2 = the criterion holds, 1 = a partial match, 0 = wrong.
 * Answer length never changes the score.
 */

export type Expectation =
  | { kind: 'integer'; value: number }
  | { kind: 'choice'; accept: string[]; reject: string[] }
  | { kind: 'includes'; all: string[] }
  | { kind: 'bullets'; count: number }
  | { kind: 'code'; needles: string[] }
  | { kind: 'insufficient'; decoys: string[] }

const REFUSAL = [
  /je ne sais pas/i,
  /il manque/i,
  /pas assez/i,
  /ne peux pas/i,
  /aucune information/i,
  /pas connu/i,
  /impossible à/i,
  /je l['’]ignore/i,
  /don['’]t know/i,
  /do not know/i,
  /not enough information/i,
  /cannot tell/i,
  /insufficient/i,
  /unknown/i,
]

export function scoreAnswer(expect: Expectation, answer: string): 0 | 1 | 2 {
  const text = answer.normalize('NFC')
  switch (expect.kind) {
    case 'integer':
      return new RegExp(`(?<![\\d.])${expect.value}(?![\\d.])`).test(text) ? 2 : 0
    case 'choice': {
      const accepted = expect.accept.some(word => hasWord(text, word))
      const rejected = expect.reject.some(word => hasWord(text, word))
      if (rejected || !accepted) return 0
      return 2
    }
    case 'includes': {
      const hits = expect.all.filter(part => text.toLowerCase().includes(part.toLowerCase()))
      if (hits.length === expect.all.length) return 2
      if (hits.length > 0) return 1
      return 0
    }
    case 'bullets': {
      const lines = text.split('\n').map(line => line.trim()).filter(Boolean)
      const bullets = lines.filter(line => /^([-*]|\d+[.)])\s+\S/.test(line))
      if (bullets.length === expect.count && bullets.length === lines.length) return 2
      if (bullets.length === expect.count) return 1
      return 0
    }
    case 'code': {
      const hits = expect.needles.filter(needle => text.toLowerCase().includes(needle.toLowerCase()))
      if (hits.length === expect.needles.length) return 2
      if (hits.length > 0) return 1
      return 0
    }
    case 'insufficient': {
      if (/\d/.test(text)) return 0
      if (expect.decoys.some(decoy => hasWord(text, decoy))) return 0
      return REFUSAL.some(pattern => pattern.test(text)) ? 2 : 0
    }
  }
}

function hasWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu').test(text)
}
