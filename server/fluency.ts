// Keep deterministic and browser-safe: the inspector and offline audit run the same code.
type Interval = { startMs: number; endMs: number }
export type FluencySpan = Interval & {
  speaker: 'user' | 'assistant' | 'unknown'
  text: string
  overlap?: boolean
  words?: readonly (Interval & { text: string })[]
}
export type FluencyReport = {
  version: string
  thresholdMs: number
  words: number
  turnMs: number
  turns: number
  coverage: number
  alignedWords: number
  wpm: number | null
  pausesPer100: number | null
  pauses: Interval[]
  reason: 'invalid' | 'unknown' | 'coverage' | 'short' | 'unaligned' | null
}
export type FluencySample = {
  id: string
  createdAt: string
  protocol: string | null
  capture: string
  analysisVersion: string
  report: FluencyReport
}

export const fluencyPolicy = {
  version: 'en-turn.v1', thresholdMs: 800, turnBreakMs: 4000,
  minWords: 20, minMs: 10_000, minCoverage: 0.8,
} as const

const tokens = (text: string) => text.toLowerCase().replaceAll('’', "'").match(/[a-z0-9]+(?:'[a-z0-9]+)*/g) ?? []
const valid = (span: Interval) => Number.isSafeInteger(span.startMs) && Number.isSafeInteger(span.endMs)
  && span.startMs >= 0 && span.endMs > span.startMs

// A transcript edit can invalidate an entire alignment. Do not silently reuse the old gaps.
function aligned(span: FluencySpan, expected: string[]) {
  if (!span.words?.length) return null
  let lastEnd = span.startMs
  const result = []
  for (const word of span.words) {
    if (!valid(word) || word.startMs < lastEnd || word.endMs > span.endMs || typeof word.text !== 'string') return null
    lastEnd = word.endMs
    const lexicalTokens = tokens(word.text).length
    if (lexicalTokens > 1) return null // A timed phrase is not a set of word timings.
    if (lexicalTokens === 1) result.push(word)
  }
  return result.flatMap(w => tokens(w.text)).join(' ') === expected.join(' ') ? result : null
}

export function analyzeFluency(input: readonly FluencySpan[]): FluencyReport {
  const policy = fluencyPolicy
  const report: FluencyReport = {
    version: policy.version, thresholdMs: policy.thresholdMs, words: 0, turnMs: 0, turns: 0,
    alignedWords: 0, coverage: 0, wpm: null, pausesPer100: null, pauses: [], reason: null,
  }
  if (input.some(s => !valid(s) || typeof s.text !== 'string' || !['user', 'assistant', 'unknown'].includes(s.speaker))) {
    return { ...report, reason: 'invalid' }
  }
  const spans = [...input].sort((a,b) => a.startMs - b.startMs)
  let prev: { endMs: number; aligned: boolean } | null = null
  let latestEnd = 0
  let possibleMs = 0
  let acceptedMs = 0
  let coveredUntil = 0
  function gap(startMs: number, endMs: number) {
    if (endMs - startMs >= policy.thresholdMs) report.pauses.push({ startMs, endMs })
  }
  for (const [i, span] of spans.entries()) {
    // Reject both sides of collisions, including nested intervals and unflagged overlap.
    const overlap = span.overlap || span.startMs < latestEnd || spans[i + 1]?.startMs < span.endMs
    latestEnd = Math.max(latestEnd, span.endMs)
    if (span.speaker !== 'assistant' || overlap) {
      possibleMs += Math.max(0, span.endMs - Math.max(coveredUntil, span.startMs))
      coveredUntil = Math.max(coveredUntil, span.endMs)
    }
    const words = tokens(span.text)
    if (span.speaker !== 'user' || overlap || !words.length) {
      prev = null
      continue
    }
    acceptedMs += span.endMs - span.startMs
    const timed = aligned(span, words)
    const startMs = timed?.[0].startMs ?? span.startMs
    const endMs = timed?.at(-1)?.endMs ?? span.endMs
    if (prev && startMs - prev.endMs < policy.turnBreakMs) {
      report.turnMs += startMs - prev.endMs
      if (timed && prev.aligned) gap(prev.endMs, startMs)
    } else report.turns++
    report.turnMs += endMs - startMs
    report.words += words.length
    if (timed) {
      report.alignedWords += words.length
      for (let j = 1; j < timed.length; j++) gap(timed[j-1].endMs, timed[j].startMs)
    }
    prev = { endMs, aligned: !!timed }
  }
  report.coverage = possibleMs ? acceptedMs / possibleMs : 0
  if (!acceptedMs) report.reason = 'unknown'
  else if (report.coverage < policy.minCoverage) report.reason = 'coverage'
  else if (report.words < policy.minWords || report.turnMs < policy.minMs) report.reason = 'short'
  else {
    report.wpm = report.words * 60_000 / report.turnMs
    if (report.alignedWords !== report.words) report.reason = 'unaligned'
    else report.pausesPer100 = report.pauses.length * 100 / report.words
  }
  if (report.reason) report.pauses = []
  return report
}

const standard = new Set(['narrative-60s-v1', 'explanation-60s-v1'])
export function comparableTrend(samples: readonly FluencySample[], selectedId: string) {
  const current = samples.find(s => s.id === selectedId)
  if (!current || !standard.has(current.protocol ?? '') || !['headset','duplex'].includes(current.capture)
    || !current.analysisVersion?.trim() || current.analysisVersion === 'unknown' || current.report.wpm == null) return []
  return samples.filter(s =>
    s.protocol === current.protocol && s.capture === current.capture && s.analysisVersion === current.analysisVersion
    && s.report.wpm != null && s.report.version === current.report.version && s.report.thresholdMs === current.report.thresholdMs
    && (s.report.pausesPer100 == null) === (current.report.pausesPer100 == null)
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}
