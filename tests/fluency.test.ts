import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { analyzeFluency, comparableTrend } from '../server/fluency.ts'
import type { FluencySample, FluencySpan } from '../server/fluency.ts'

// Ten words × 500ms = five seconds. Repeated words count, contractions count once.
function part(startMs: number, speaker: FluencySpan['speaker'] = 'user'): FluencySpan {
  const text = "I'm trying to to keep both feet off the wall."
  const words = text.split(' ').map((text, i) => ({ startMs: startMs + 500 * i, endMs: startMs + 500 * (i+1), text }))
  return { speaker, startMs, endMs: startMs + 5000, text, words }
}
test('measures only user time, with intra-turn gap at the 800ms boundary and auditable offsets', () => {
  const data = [part(5800), part(0)]
  const r = analyzeFluency(data)
  assert.equal(r.words, 20)
  assert.equal(r.turns, 1)
  assert.equal(r.turnMs, 10800)
  assert.equal(r.wpm, 20 * 60000 / 10800)
  assert.equal(r.pausesPer100, 5)
  assert.deepEqual(r.pauses, [{ startMs: 5000, endMs: 5800 }])
  assert.equal(data[0].startMs, 5800)
  assert.equal(analyzeFluency([part(0), part(5799)]).pausesPer100, 0)
  assert.equal(analyzeFluency([part(0), part(9000)]).turns, 2)
  const sameTurn = { ...part(0), text: part(0).text + ' ' + part(5800).text, endMs: 10800, words: [...part(0).words!, ...part(5800).words!] }
  assert.deepEqual(analyzeFluency([sameTurn]), r)
})
test('assistant / unknown interrupt runs, overlaps are excluded even if unmarked', () => {
  const r = analyzeFluency([part(0), part(5000,'assistant'), part(10000)])
  assert.deepEqual([r.turns, r.turnMs, r.wpm, r.pausesPer100], [2, 10000, 120, 0])
  const embedded = { startMs: 3000, endMs: 3300, speaker:'assistant' as const, text:'yes' }
  assert.equal(analyzeFluency([part(0), embedded, part(5000)]).words, 10)
  assert.equal(analyzeFluency([part(0), part(5000), part(10000, 'unknown')]).reason, 'coverage')
  assert.equal(analyzeFluency([part(0), part(5000), {...part(10000), overlap:true}]).wpm, null)
  assert.equal(analyzeFluency([part(0, 'unknown')]).wpm, null)
  assert.equal(analyzeFluency([part(0)]).reason, 'short')
  assert.equal(analyzeFluency([{ ...part(0), endMs: 0 }]).reason, 'invalid')
  assert.equal(analyzeFluency([]).pausesPer100, null)
})
test('manual or stale alignments cannot invent zero pauses', () => {
  for (const span of [{ ...part(0), words:undefined }, { ...part(0), text:part(0).text.replace('feet','legs') },
    { ...part(0), words:part(0).words!.toReversed() }]) {
    const r = analyzeFluency([span, part(5800)])
    assert.equal(r.wpm, 20 * 60000 / 10800)
    assert.equal(r.pausesPer100, null)
    assert.equal(r.reason, 'unaligned')
    assert.equal(r.pauses.length, 0)
  }
})
test('trends are ordered, valid, versioned and comparable, never free chat', () => {
  const report = analyzeFluency([part(0),part(5000)])
  const base: FluencySample = { report, id:'a', createdAt:'2026-01-01', protocol:'narrative-60s-v1', capture:'headset', analysisVersion:'manual-v1' }
  const list = [{...base, id:'b', createdAt:'2026-01-02'}, base,
    {...base, id:'c', capture:'duplex'}, {...base, id:'d', protocol:'free'}, {...base, id:'e', protocol:null},
    {...base, id:'f', analysisVersion:'new'}, {...base, id:'g', report:{...report, version:'new'}},
    {...base, id:'h', report:analyzeFluency([])}, {...base, id:'i', report:{...report,pausesPer100:null}}]
  assert.deepEqual(comparableTrend(list,'a').map(s=>s.id), ['a','b'])
  for (const id of ['d','e','h','missing']) assert.deepEqual(comparableTrend(list,id), [])
})
test('local benchmark rejects a misplaced pause even if gap count is unchanged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fluency-'))
  try {
    const run = () => spawnSync(process.execPath, ['scripts/calibrate.ts', dir], { encoding:'utf8' })
    const exportData = { analysisVersion:'synthetic', spans:[part(0),part(5800)] }
    writeFileSync(join(dir,'sample.json'), JSON.stringify(exportData))
    const gold = (startMs:number) => writeFileSync(join(dir,'sample.gold.json'), JSON.stringify({
      words:20, turnMs:10800, expected:'full', pauses:[{ startMs, endMs:startMs+800 }],
    }))
    gold(5000)
    assert.equal(run().status, 0)
    gold(4000)
    const result = run()
    assert.equal(result.status, 1)
    assert.equal(JSON.parse(result.stdout).reports[0].missedPauses, 1)
  } finally { rmSync(dir, { recursive:true, force:true }) }
})

test('an imported phrase spanning many words does not masquerade as word-level alignment', () => {
  const text = 'This is a conversation where one timestamp covers many words and we cannot tell which of those words were separated by gaps.'
  const whole = { startMs: 0, endMs: 15_000, text }
  const report = analyzeFluency([{ ...whole, speaker: 'user', words: [whole] }])
  assert.ok(report.wpm !== null)
  assert.equal(report.alignedWords, 0)
  assert.equal(report.pausesPer100, null)
  assert.equal(report.reason, 'unaligned')
})
