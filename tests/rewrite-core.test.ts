import { expect, test } from 'bun:test'
import { analyzeFluency, calibrate } from '../packages/core/fluency.ts'
import { parseCohere } from '../apps/server/media/cohere.ts'
import { createAssessor } from '../apps/server/training/assessor.ts'
import type { Span } from '../packages/protocol/index.ts'

function turn(startMs: number): Span {
  const text = "I'm trying to to keep both feet off the wall."
  return {
    startMs, endMs: startMs + 5000, speaker: 'user', text, overlap: false,
    words: text.split(' ').map((text, i) => ({ startMs: startMs + 500*i, endMs: startMs + 500*(i+1), text })),
  }
}

test('a one-millisecond difference at the pause threshold changes the result; interruptions are not pauses', () => {
  const first = turn(0)
  expect(analyzeFluency([first, turn(5799)]).pausesPer100).toBe(0)
  expect(analyzeFluency([turn(5800), first])).toMatchObject({
    coverage: 1, alignedWords: 20, words: 20, pausesPer100: 5, turnMs: 10800, turns: 1, wpm: 20 * 60_000 / 10800,
  })
  expect(analyzeFluency([first, turn(9000)])).toMatchObject({ turns: 2, pausesPer100: 0, wpm: 120 })
  const reply = { ...turn(5000), speaker: 'assistant' as const }
  expect(analyzeFluency([first, reply, turn(10_000)])).toMatchObject({ words: 20, turns: 2, pausesPer100: 0, wpm: 120 })
})

test('insufficient, overlapping or ambiguous learner speech never gets a misleading score', () => {
  expect(analyzeFluency([turn(0)])).toMatchObject({ reason: 'short', wpm: null })
  expect(analyzeFluency([{ ...turn(0), speaker: 'unknown' }])).toMatchObject({ reason: 'unknown', wpm: null })
  expect(analyzeFluency([turn(0), turn(5000), { ...turn(10_000), speaker: 'unknown' }]))
    .toMatchObject({ reason: 'coverage', wpm: null })
  const interruption: Span = { startMs: 2000, endMs: 2700, text: 'ok', speaker: 'assistant', overlap: false }
  expect(analyzeFluency([turn(0), interruption, turn(5000)])).toMatchObject({ words: 10, wpm: null })
  expect(analyzeFluency([{ ...turn(0), overlap: true }, turn(5000)])).toMatchObject({ words: 10, wpm: null })
  expect(analyzeFluency([{ ...turn(0), startMs: -1 }])).toMatchObject({ reason: 'invalid', wpm: null })
})

test('manual edits, phrase timestamps and reordered words cannot manufacture a zero pause count', () => {
  const first = turn(0)
  const phrase = { startMs: 0, endMs: 5000, text: first.text }
  for (const patch of [
    { words: undefined }, { words: [phrase] }, { text: first.text.replace('feet', 'legs') },
    { words: first.words!.toReversed() },
  ]) {
    const report = analyzeFluency([{ ...first, ...patch }, turn(5800)])
    expect(report).toMatchObject({ wpm: 20 * 60_000 / 10800, pausesPer100: null, pauses: [], reason: 'unaligned' })
  }
})

test('calibration compares gap locations, not just counts', () => {
  const spans = [turn(0), turn(5800)]
  const check = (startMs: number) => calibrate(spans, {
    expected: 'full', words: 20, turnMs: 10800, pauses: [{ startMs, endMs: startMs + 800 }],
  })
  expect(check(5000).pass).toBe(true)
  expect(check(3000)).toMatchObject({ pass: false, missedPauses: 1, extraPauses: 1 })
})

test('Cohere CLI preserves hesitations and exact offsets and rejects incomplete or misaligned reports', () => {
  const report = `run: ok
text: Um, I I tried. Again.
segments: 1
  [   0.00 ->    3.50] Um, I I tried. Again.
words: 5
  [   0.10 ->    0.21] Um,
  [   0.25 ->    0.50] I
  [   0.51 ->    0.70] I
  [   0.71 ->    1.20] tried.
  [   2.41 ->    3.20] Again.`
  const clips = parseCohere(report.replaceAll('\n', '\r\n'))
  expect(clips.map(c => [c.startMs, c.endMs, c.text])).toEqual([[100, 1200, 'Um, I I tried.'], [2410, 3200, 'Again.']])
  expect(clips.flatMap(c => c.words).length).toBe(5)
  for (const malformed of [report.replace('run: ok', 'run: failed'), report.replace('words: 5', 'words: 7'), report.replace('3.20', '8.00')]) {
    expect(() => parseCohere(malformed)).toThrow()
  }
})

test('provider uses explicit model and base URL, refuses cleartext remote endpoints and never follows redirects', async () => {
  const config = { apiKey: 'fake', model: 'test-model' }
  expect(() => createAssessor({ ...config, baseUrl: 'http://cloud.example.org' })).toThrow()
  const text = 'I can success once every three attempts.'
  const transport = (async (url: unknown, init?: RequestInit) => {
    expect(url).toBe('https://proxy.example.org/v1/chat/completions')
    expect(init?.redirect).toBe('error')
    const payload = JSON.parse(String(init?.body))
    expect(payload.model).toBe(config.model)
    expect(payload.store).toBe(false)
    expect(JSON.parse(payload.messages[1].content)).toEqual({ transcript: text })
    return Response.json({ choices: [{ message: { content: '{"items":[]}' } }] })
  }) as typeof fetch
  const ask = createAssessor({ ...config, baseUrl: 'https://proxy.example.org/v1/', transport })
  expect(await ask(text)).toEqual({ items: [] })
})
