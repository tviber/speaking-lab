import { calibrate } from '../packages/core/fluency.ts'
import type { Sidecar, Interval } from '../packages/protocol/index.ts'

const [sidecarFile, reference] = Bun.argv.slice(2)
if (!sidecarFile || !reference) throw new Error('Usage: bun scripts/calibrate.ts reviewed.json gold.json')
const files = [sidecarFile, reference].map(p => Bun.file(p))
if (files.some(f => f.size > 8 * 1024 * 1024)) throw new Error('Input exceeds 8 MiB.')
const [sidecar, gold] = await Promise.all(files.map(f => f.json())) as [Sidecar, {
  sha256: string; words: number; turnMs: number; pauses: Interval[]; expected: 'withhold' | 'wpm-only' | 'full'
}]
if (!/^[a-f0-9]{64}$/.test(gold.sha256) || sidecar.sha256 !== gold.sha256 ||
    !Number.isSafeInteger(gold.words) || gold.words < 0 || !Number.isSafeInteger(gold.turnMs) || gold.turnMs < 0 ||
    !['withhold','wpm-only','full'].includes(gold.expected) || !Array.isArray(gold.pauses) ||
    gold.pauses.some(p => !Number.isSafeInteger(p.startMs) || !Number.isSafeInteger(p.endMs) || p.startMs < 0 || p.endMs <= p.startMs) ||
    !Array.isArray(sidecar.spans)) throw new Error('Invalid reference labels or audio hashes do not match.')
const result = calibrate(sidecar.spans, gold)
console.log(JSON.stringify(result,null,2))
if (!result.pass) process.exitCode = 1
