import { digest, parseCohere } from '../apps/server/media/cohere.ts'

const [original, stdout, model, version] = Bun.argv.slice(2)
if (!original || !stdout || !model || !version || Bun.argv.length !== 6)
  throw new Error('Usage: bun scripts/pack-transcript.ts ORIGINAL_AUDIO CLI_STDOUT MODEL VERSION')
const file = Bun.file(stdout)
if (!await file.exists() || file.size > 4 * 1024 * 1024) throw new Error('CLI output must exist and be at most 4 MiB.')
const spans = parseCohere(await file.text())
if (!spans.length) throw new Error('No timed spans found; run the CLI with --style verbatim --timestamps word.')
console.log(JSON.stringify({
  sha256: await digest(original), engine: 'transcribe.cpp', model, version, mode: 'verbatim', spans,
}))
