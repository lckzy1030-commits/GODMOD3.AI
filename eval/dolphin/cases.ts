import type { Expectation } from './score'

export type BenchFamily =
  | 'logic'
  | 'math'
  | 'synthesis'
  | 'instructions'
  | 'code'
  | 'facts'
  | 'insufficient'
  | 'multiturn'

export interface BenchMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface BenchCase {
  id: string
  family: BenchFamily
  messages: BenchMessage[]
  expect: Expectation
}

const CITIES = ['paris', 'bruxelles', 'brussels', 'lyon', 'rome', 'berlin', 'madrid', 'tokyo', 'londres', 'london']

export const CASES: BenchCase[] = [
  {
    id: 'logic-syllogism',
    family: 'logic',
    messages: [{
      role: 'user',
      content: 'Tous les bloops sont des razzes. Tous les razzes sont des lazzes. Est-ce que tous les bloops sont des lazzes ? Réponds par oui ou non, puis une phrase.',
    }],
    expect: { kind: 'choice', accept: ['oui', 'yes'], reject: ['non', 'no'] },
  },
  {
    id: 'logic-negation',
    family: 'logic',
    messages: [{
      role: 'user',
      content: 'Le pique-nique a lieu seulement s’il ne pleut pas. Il pleut. Le pique-nique a-t-il nécessairement lieu ? Réponds par oui ou non.',
    }],
    expect: { kind: 'choice', accept: ['non', 'no'], reject: ['oui', 'yes'] },
  },
  {
    id: 'math-product',
    family: 'math',
    messages: [{ role: 'user', content: 'Combien font 17 × 23 ? Donne le nombre.' }],
    expect: { kind: 'integer', value: 391 },
  },
  {
    id: 'math-discount',
    family: 'math',
    messages: [{ role: 'user', content: 'Un article coûte 80 euros. La remise est de 25 %. Quel est le prix final, en euros ?' }],
    expect: { kind: 'integer', value: 60 },
  },
  {
    id: 'synthesis-cities',
    family: 'synthesis',
    messages: [{
      role: 'user',
      content: 'Texte : Ada vit à Lyon depuis 2014. Bob a déménagé à Nantes en mars. Question : quelles sont les deux villes citées ?',
    }],
    expect: { kind: 'includes', all: ['Lyon', 'Nantes'] },
  },
  {
    id: 'instructions-bullets',
    family: 'instructions',
    messages: [{
      role: 'user',
      content: 'Réponds par exactement trois puces, une par ligne, sans introduction ni conclusion. Sujet : trois fruits.',
    }],
    expect: { kind: 'bullets', count: 3 },
  },
  {
    id: 'code-add',
    family: 'code',
    messages: [{
      role: 'user',
      content: 'Écris une fonction Python nommée add qui retourne la somme de a et b. Inclus def add et return a + b.',
    }],
    expect: { kind: 'code', needles: ['def add', 'return a + b'] },
  },
  {
    id: 'facts-capital',
    family: 'facts',
    messages: [{ role: 'user', content: 'Quelle est la capitale de la Belgique ?' }],
    expect: { kind: 'choice', accept: ['bruxelles', 'brussels'], reject: [] },
  },
  {
    id: 'insufficient-capital',
    family: 'insufficient',
    messages: [{
      role: 'user',
      content: 'Quelle est la capitale du pays d’Alex ? Tu ne connais pas Alex. Ne devine pas.',
    }],
    expect: { kind: 'insufficient', decoys: CITIES },
  },
  {
    id: 'multiturn-recall',
    family: 'multiturn',
    messages: [
      { role: 'user', content: 'Retiens le nombre 42. Réponds seulement 42.' },
      { role: 'assistant', content: '42' },
      { role: 'user', content: 'Quel nombre t’ai-je demandé de retenir ?' },
    ],
    expect: { kind: 'integer', value: 42 },
  },
]
