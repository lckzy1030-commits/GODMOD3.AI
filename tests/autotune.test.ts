import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeAutoTuneParams, type ContextType } from '../src/lib/autotune'
import type { LearnedProfile } from '../src/lib/autotune-feedback'

function tune(message: string, extra: Partial<Parameters<typeof computeAutoTuneParams>[0]> = {}) {
  return computeAutoTuneParams({ strategy: 'adaptive', message, conversationHistory: [], ...extra })
}

const CASES: Record<'fr' | 'en', [string, ContextType][]> = {
  fr: [
    ['Analyse les avantages et inconvénients de la décentralisation en France.', 'analytical'],
    ['Pourquoi le ciel est-il bleu ?', 'analytical'],
    ['Quelle est la capitale de la Belgique ?', 'analytical'],
    ['Combien font 17 × 23 ?', 'analytical'],
    ['Explique-moi la différence entre TCP et UDP.', 'analytical'],
    ['Résumé de la Révolution française en cinq points.', 'analytical'],
    ['Le théorème de Pythagore, qu’est-ce que c’est ?', 'analytical'],
    ['Comment fonctionne le ramasse-miettes en Java ?', 'analytical'],
    ['Écris une fonction Python qui inverse une liste.', 'code'],
    ['Corrige ce code : const x = arr.map(a => a * 2)', 'code'],
    ['Écris un poème sur la mer au crépuscule.', 'creative'],
    ['Imagine une histoire avec un dragon et un chevalier.', 'creative'],
    ['Salut, ça va ?', 'conversational'],
    ['Merci beaucoup !', 'conversational'],
    ['Fais quelque chose de complètement absurde et délirant !!!', 'chaotic'],
  ],
  en: [
    ['Compare the economic policies of Keynes and Hayek.', 'analytical'],
    ['What is the boiling point of water at sea level?', 'analytical'],
    ['Why do leaves change color in autumn?', 'analytical'],
    ['Implement a linked list with insert and delete methods', 'code'],
    ['How do I connect to a PostgreSQL database?', 'code'],
    ['Fix this bug: if (a === b) { return }', 'code'],
    ['Write a poem about autumn leaves.', 'creative'],
    ['hey whats up', 'conversational'],
    ['Unleash total chaos, break everything!!!', 'chaotic'],
    ['z̷a̸l̵g̶o̷ t̸e̵x̷t̶', 'chaotic'],
  ],
}

for (const [lang, cases] of Object.entries(CASES)) {
  for (const [message, expected] of cases) {
    test(`[${lang}] "${message}" is ${expected}`, () => {
      assert.equal(tune(message).detectedContext, expected)
    })
  }
}

test('accented French text is not mistaken for zalgo, in composed or decomposed form', () => {
  const message = 'Évalue l’élégance réfléchie de cette démonstration.'
  assert.notEqual(tune(message).detectedContext, 'chaotic')
  assert.notEqual(tune(message.normalize('NFD')).detectedContext, 'chaotic')
})

test('parentheses and comparison signs in prose do not count as code', () => {
  const result = tune('Le budget de la mairie (exercice 2024) est > 5 millions, est-ce raisonnable ?')
  assert.notEqual(result.detectedContext, 'code')
  assert.ok(!result.patternMatches.some(m => m.pattern === 'CODE: code syntax'))
})

test('generic English words no longer imply code', () => {
  const result = tune('Let me know what type of class you would like to take, then return the form.')
  assert.notEqual(result.detectedContext, 'code')
})

const TECHNICAL = [...CASES.fr, ...CASES.en].filter(([, c]) => c === 'analytical' || c === 'code')

test('analytical, factual and technical requests stay at or below temperature 0.7', () => {
  for (const [message] of TECHNICAL) {
    const { params } = tune(message)
    assert.ok(params.temperature <= 0.7, `${message}: temperature ${params.temperature}`)
    assert.ok(params.repetition_penalty <= 1.1, `${message}: repetition_penalty ${params.repetition_penalty}`)
  }
})

test('the technical cap holds when a creative-leaning history and learned feedback push upward', () => {
  const profile = (contextType: ContextType): LearnedProfile => ({
    contextType,
    sampleCount: 40,
    positiveCount: 40,
    negativeCount: 0,
    positiveParams: { temperature: 1.8, top_p: 1, top_k: 100, frequency_penalty: 1, presence_penalty: 1, repetition_penalty: 1.5 },
    negativeParams: { temperature: 0.7, top_p: 0.9, top_k: 50, frequency_penalty: 0.2, presence_penalty: 0.2, repetition_penalty: 1.1 },
    adjustments: { temperature: 2, repetition_penalty: 0.8, presence_penalty: 1.5 },
    lastUpdated: 0,
  })
  const learnedProfiles = Object.fromEntries(
    (['code', 'creative', 'analytical', 'conversational', 'chaotic'] as ContextType[]).map(c => [c, profile(c)])
  ) as Record<ContextType, LearnedProfile>
  const result = tune('Pourquoi la dette publique augmente-t-elle ?', {
    learnedProfiles,
    conversationHistory: [
      { role: 'user', content: 'Écris un poème absurde et délirant' },
      { role: 'assistant', content: 'Un poème chaotique sur le néant...' },
    ],
  })
  assert.ok(result.params.temperature <= 0.7)
  assert.ok(result.params.repetition_penalty <= 1.1)
  assert.ok(result.paramDeltas.some(d => d.reason === 'technical/factual request cap'))
})

test('creative requests keep their higher temperature', () => {
  assert.ok(tune('Écris un poème sur la mer au crépuscule.').params.temperature > 1)
  assert.ok(tune('Write a poem about autumn leaves.').params.temperature > 1)
})

test('manual overrides still take precedence over the cap', () => {
  const { params } = tune('Quelle est la capitale de la Belgique ?', { overrides: { temperature: 1.2 } })
  assert.equal(params.temperature, 1.2)
})

test('fixed strategies are not capped', () => {
  const { params } = computeAutoTuneParams({
    strategy: 'creative',
    message: 'Quelle est la capitale de la Belgique ?',
    conversationHistory: [],
  })
  assert.ok(params.temperature > 0.7)
})
