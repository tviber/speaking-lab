import type { Interval, Metric, Span, Word } from '../protocol/index.ts'

export const policy = {
  version: 'en-turn.v2', minCoverage: 0.8, minWords: 20, minMs: 10_000,
  thresholdMs: 800, breakMs: 4_000,
} as const

type Speech = Omit<Span, 'overlap'> & { overlap?: boolean }
const tokens = (s: string): string[] => s.toLowerCase().replaceAll('’', "'").match(/[a-z0-9]+(?:'[a-z0-9]+)*/g) ?? []
const valid = (s: Interval) => Number.isSafeInteger(s.startMs) && s.startMs >= 0 &&
  Number.isSafeInteger(s.endMs) && s.endMs > s.startMs

// A timestamp for a phrase isn't evidence that there were zero pauses within it.
function alignment(s: Speech, expected: string[]) {
  const aligned: Word[] = []
  let end = s.startMs
  for (const word of s.words ?? []) {
    if (!valid(word) || word.startMs < end || word.endMs > s.endMs || typeof word.text !== 'string') return
    end = word.endMs
    const parts = tokens(word.text)
    if (parts.length > 1) return
    if (parts.length === 0) continue
    if (parts[0] !== expected[aligned.length]) return
    aligned.push(word)
  }
  return aligned.length === expected.length ? aligned : undefined
}

export function analyzeFluency(spans: readonly Speech[]): Metric & { turns: number } {
  const result: Metric & { turns: number } = {
    version: policy.version, thresholdMs: policy.thresholdMs, words: 0, alignedWords: 0, turnMs: 0,
    coverage: 0, pauses: [], reason: null, turns: 0, wpm: null, pausesPer100: null,
  }
  if (spans.some(s => !valid(s) || typeof s.text !== 'string' || !['user', 'unknown', 'assistant'].includes(s.speaker))) {
    result.reason = 'invalid'
    return result
  }
  const sorted = [...spans].sort((a, b) => a.startMs - b.startMs)
  let accepted = 0, possible = 0, boundary = 0, last = 0
  let previousEnd: number | null = null
  const count = (start: number, end: number) => {
    if (previousEnd === null || start - previousEnd >= policy.breakMs) {
      result.turns++
    } else {
      result.turnMs += start - previousEnd
      if (start - previousEnd >= policy.thresholdMs) result.pauses.push({ startMs: previousEnd, endMs: start })
    }
    previousEnd = end
    result.turnMs += end - start
  }
  for (const [i, span] of sorted.entries()) {
    // Track the furthest end, not just the previous interval: one speaker can enclose several others.
    const collided = span.overlap || span.startMs < last || sorted[i+1]?.startMs < span.endMs
    last = Math.max(last, span.endMs)
    if (span.speaker !== 'assistant' || collided) {
      possible += Math.max(0, span.endMs - Math.max(boundary, span.startMs))
      boundary = Math.max(boundary, span.endMs)
    }
    const words = tokens(span.text)
    if (collided || span.speaker !== 'user' || !words.length) {
      previousEnd = null
      continue
    }
    accepted += span.endMs - span.startMs
    result.words += words.length
    const aligned = alignment(span, words)
    if (aligned) {
      result.alignedWords += words.length
      for (const word of aligned) count(word.startMs, word.endMs)
    } else count(span.startMs, span.endMs)
  }
  result.coverage = possible ? accepted / possible : 0
  if (!accepted) result.reason = 'unknown'
  else if (result.coverage < policy.minCoverage) result.reason = 'coverage'
  else if (result.words < policy.minWords || result.turnMs < policy.minMs) result.reason = 'short'
  else {
    result.wpm = result.words * 60_000 / result.turnMs
    if (result.words === result.alignedWords) result.pausesPer100 = result.pauses.length * 100 / result.words
    else result.reason = 'unaligned'
  }
  if (result.reason) result.pauses = []
  return result
}

export type Annotation = {
  words: number; turnMs: number; pauses: Interval[]; expected: 'full' | 'wpm-only' | 'withhold'
}
export function calibrate(spans: readonly Speech[], gold: Annotation) {
  if (!Number.isSafeInteger(gold.words) || gold.words < 0 || !Number.isSafeInteger(gold.turnMs) || gold.turnMs < 0 ||
    !['full', 'wpm-only', 'withhold'].includes(gold.expected) || !Array.isArray(gold.pauses) ||
    (gold.pauses.length && gold.expected !== 'full') || gold.pauses.some(p => !valid(p) || p.endMs - p.startMs < policy.thresholdMs))
    throw Error('Invalid reference annotations')
  const metrics = analyzeFluency(spans)
  const unmatched = [...gold.pauses]
  let extraPauses = 0
  for (const pause of metrics.pauses) {
    const index = unmatched.findIndex(p => Math.abs(p.startMs - pause.startMs) <= 200 && Math.abs(p.endMs - pause.endMs) <= 200)
    if (index === -1) extraPauses++
    else unmatched.splice(index, 1)
  }
  const actual = metrics.wpm === null ? 'withhold' : metrics.pausesPer100 === null ? 'wpm-only' : 'full'
  const wordError = metrics.words - gold.words, durationError = metrics.turnMs - gold.turnMs
  const pass = !extraPauses && !unmatched.length && metrics.reason !== 'invalid' && actual === gold.expected &&
    Math.abs(wordError) <= gold.words * 0.05 && Math.abs(durationError) <= Math.max(200, gold.turnMs * 0.05)
  return { pass, actual, wordError, durationError, extraPauses, missedPauses: unmatched.length }
}
