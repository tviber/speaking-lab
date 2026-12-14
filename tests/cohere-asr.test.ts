import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { localCohere, parseCohere } from '../server/cohere-asr.ts'
import { InputError } from '../server/domain.ts'

// Single-file output format from transcribe.cpp 0.6.0 examples/cli/asr.cpp.
const output = `audio: test.wav
  duration:   4.000 s
  name:       Cohere Transcribe 2.0 nano
run: ok
text: I, I did. Um, yes!
segments: 1
  [   0.00 ->    4.00] I, I did. Um, yes!
words: 5
  [   0.12 ->    0.29] I,
  [   0.30 ->    0.49] I
  [   0.50 ->    1.22] did.
  [   2.31 ->    2.89] Um,
  [   2.90 ->    3.13] yes!
  realtime:   2x (2000 ms for 4.0 s)
`

test('Cohere verbatim CLI preserves repeats, fillers, punctuation and exact time offsets', () => {
  const spans = parseCohere(output.replaceAll('\n', '\r\n'))
  assert.deepEqual(spans.map(s => [s.startMs, s.endMs, s.text]), [[120, 1220, 'I, I did.'], [2310, 3130, 'Um, yes!']])
  assert.deepEqual(spans[0].words?.[1], { startMs: 300, endMs: 490, text: 'I' })
  assert.equal(spans[1].words?.length, 2)
  assert.throws(() => parseCohere(output.replace('run: ok', 'run: output truncated')), InputError)
  assert.throws(() => parseCohere(output.replace('words: 5', 'words: 7')), InputError)
  assert.throws(() => parseCohere(output.replace('3.13', '5.00')), InputError)
})

test('binding tables keep unaligned pieces, reject non-integral and misplaced times', () => {
  const a = { t0_ms: 0, t1_ms: 500, text: 'Hello' }
  const b = { t0_ms: 510, t1_ms: 700, text: 'again.' }
  const parsed = parseCohere({ segments: [a, b], words: [b] })
  assert.deepEqual(parsed[0], { startMs: 0, endMs: 500, text: 'Hello', words: [] })
  assert.equal(parsed[1].words?.[0].text, 'again.')
  assert.throws(() => parseCohere({ segments: [a], words: [{ ...a, t1_ms: 0.5 }] }), InputError)
  assert.throws(() => parseCohere({ segments: [b], words: [a] }), InputError)
  assert.throws(() => parseCohere({ segments: [a, b] }), InputError)
})

test('offline provider only invokes a local Cohere v2 model, with explicit verbatim word flags',
  { skip: process.platform === 'win32' }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'sl-test-asr-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    const model = join(dir, 'test model.gguf')
    const binary = join(dir, 'local cli')
    const audio = join(dir, 'input & example.wav')
    // Validate actual argv, not a string containing expected flags.
    writeFileSync(binary, [
      '#!/bin/sh', 'set -eu',
      '[ "$#" = 11 ] && [ "$1" = -m ] && [ "$2" = "' + model + '" ] || exit 2',
      '[ "$3 $4 $5 $6 $7 $8 $9 ${10}" = "-l en --style verbatim --timestamps word --threads 4" ] || exit 3',
      '[ "${11}" = "' + audio + '" ] || exit 4',
      "cat <<'RESULT'", output, 'RESULT',
    ].join('\n'), { mode: 0o700 })
    const transcribe = localCohere(model, binary)
    const signal = new AbortController().signal
    writeFileSync(model, 'GGUF unrelated model')
    await assert.rejects(transcribe(audio, signal), InputError)
    writeFileSync(model, Buffer.concat([Buffer.from('GGUFgeneral.architecture'),
      Buffer.from([8, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0]), Buffer.from('cohere_v2 cohere-transcribe-2.0-nano')]))
    const result = await transcribe(audio, signal) as {version: string; spans: unknown[]}
    assert.match(result.version, /^cohere-2\.0-nano:[a-f0-9]+:cli-[a-f0-9]+:en-verbatim-word-v1$/)
    assert.deepEqual(result.spans, parseCohere(output))
    appendFileSync(binary, '\n# new build\n')
    assert.notEqual((await transcribe(audio, signal) as { version: string }).version, result.version)
    await assert.rejects(transcribe(audio, AbortSignal.abort()))
  })

// Captured from a synthetic English WAV using transcribe.cpp v0.6.0 + Nano Q4_K_M.
// Only model output, never a personal recording or local path.
test('real Nano output preserves every aligned word when splitting review clips', () => {
  const captured = `run: ok
text: Last Saturday, I went to the tennis court and practiced my serve. I got about one serve in every three attempts. Then a friend joined me and we played for about an hour. I still need to improve, but I am feeling more consistent.
segments: 1
  [   0.00 ->   12.35] Last Saturday, I went to the tennis court and practiced my serve. I got about one serve in every three attempts. Then a friend joined me and we played for about an hour. I still need to improve, but I am feeling more consistent.
words: 44
  [   0.21 ->    0.60] Last
  [   0.60 ->    1.15] Saturday,
  [   1.15 ->    1.30] I
  [   1.30 ->    1.53] went
  [   1.53 ->    1.65] to
  [   1.65 ->    1.74] the
  [   1.74 ->    2.09] tennis
  [   2.09 ->    2.39] court
  [   2.39 ->    2.56] and
  [   2.56 ->    3.05] practiced
  [   3.05 ->    3.21] my
  [   3.21 ->    3.65] serve.
  [   3.75 ->    3.87] I
  [   3.87 ->    4.08] got
  [   4.08 ->    4.38] about
  [   4.38 ->    4.60] one
  [   4.60 ->    4.88] serve
  [   4.88 ->    4.98] in
  [   4.98 ->    5.32] every
  [   5.32 ->    5.60] three
  [   5.60 ->    6.16] attempts.
  [   6.25 ->    6.43] Then
  [   6.43 ->    6.50] a
  [   6.50 ->    6.84] friend
  [   6.84 ->    7.22] joined
  [   7.22 ->    7.37] me
  [   7.37 ->    7.51] and
  [   7.51 ->    7.64] we
  [   7.64 ->    7.97] played
  [   7.97 ->    8.13] for
  [   8.13 ->    8.38] about
  [   8.38 ->    8.46] an
  [   8.46 ->    8.82] hour.
  [   8.99 ->    9.14] I
  [   9.14 ->    9.45] still
  [   9.45 ->    9.74] need
  [   9.74 ->    9.90] to
  [   9.91 ->   10.29] improve,
  [  10.29 ->   10.43] but
  [  10.43 ->   10.57] I
  [  10.57 ->   10.75] am
  [  10.75 ->   11.23] feeling
  [  11.23 ->   11.42] more
  [  11.42 ->   12.19] consistent.`
  const spans = parseCohere(captured)
  assert.equal(spans.length, 4)
  assert.equal(spans.flatMap(s => s.words).length, 44)
  assert.equal(spans[0].startMs, 210)
  assert.equal(spans.at(-1)?.endMs, 12190)
  assert.equal(spans.map(s => s.text).join(' '), captured.split('\n')[1].slice(6))
})
