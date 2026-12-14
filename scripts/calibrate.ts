// Compare independently hand-labelled timings/counts to a recording export. No uploads.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyzeFluency, fluencyPolicy } from '../server/fluency.ts'
import type { FluencySpan } from '../server/fluency.ts'

type Gold = {
  words: number
  turnMs: number
  expected: 'full' | 'wpm-only' | 'withhold'
  pauses: { startMs: number; endMs: number }[]
}
const dir = process.argv[2]
if (!dir) throw Error('Usage: node scripts/calibrate.ts .data/calibration')
const goldFiles = readdirSync(dir).filter(name => name.endsWith('.gold.json')).sort()
if (!goldFiles.length) throw Error('No *.gold.json labels')
const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'))
const reports = goldFiles.map(name => {
  const label: Gold = read(name)
  if (!['full', 'wpm-only', 'withhold'].includes(label.expected)
    || !Number.isSafeInteger(label.words) || label.words < 0 || !Number.isSafeInteger(label.turnMs) || label.turnMs < 0
    || !Array.isArray(label.pauses) || (label.expected !== 'full' && label.pauses.length)
    || label.pauses.some(p => !Number.isSafeInteger(p.startMs) || !Number.isSafeInteger(p.endMs)
      || p.startMs < 0 || p.endMs - p.startMs < fluencyPolicy.thresholdMs)) throw Error('Invalid manual label: ' + name)
  const { spans, analysisVersion } = read(name.replace(/\.gold\.json$/, '.json')) as { spans: FluencySpan[], analysisVersion: string }
  if (!Array.isArray(spans) || !analysisVersion) throw Error('Expected a saved recording detail JSON for ' + name)
  const report = analyzeFluency(spans)
  const actual = report.wpm === null ? 'withhold' : report.pausesPer100 === null ? 'wpm-only' : 'full'
  const wordError = report.words - label.words
  const durationError = report.turnMs - label.turnMs
  const unmatched = [...label.pauses]
  let extraPauses = 0
  for (const gap of report.pauses) {
    const hit = unmatched.findIndex(p => Math.abs(p.startMs - gap.startMs) <= 200 && Math.abs(p.endMs - gap.endMs) <= 200)
    if (hit < 0) extraPauses++
    else unmatched.splice(hit, 1)
  }
  const pass = report.reason !== 'invalid' && actual === label.expected
    && Math.abs(wordError) <= label.words * 0.05 && Math.abs(durationError) <= Math.max(200, label.turnMs * 0.05)
    && !extraPauses && !unmatched.length
  return { name, analysisVersion, pass, expected: label.expected, actual, wordError, durationError, extraPauses, missedPauses: unmatched.length }
})
console.log(JSON.stringify({ policy: fluencyPolicy, cases: reports.length, reports }, null, 2))
if (reports.some(r => !r.pass)) process.exitCode = 1
