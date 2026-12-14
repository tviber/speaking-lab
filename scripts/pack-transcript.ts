import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { parseCohere } from '../server/cohere-asr.ts'

const [audio, results, version, ...extra] = process.argv.slice(2)
if (!audio || !results || !version?.trim() || version.length > 140 || extra.length) {
  console.error('Usage: node scripts/pack-transcript.ts ORIGINAL_AUDIO TRANSCRIBE_CLI_STDOUT ENGINE_AND_MODEL_VERSION')
  process.exit(2)
}
try {
  if ((await stat(results)).size > 4 * 1024 * 1024) throw new Error('Transcript file exceeds 4 MiB.')
  const spans = parseCohere(await readFile(results, 'utf8'))
  if (!spans.length) throw new Error('No timed spans found.')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(audio)) hash.update(chunk)
  console.log(JSON.stringify({
    schema: 'speaking-lab.timed-transcript.v1', mode: 'verbatim',
    audioSha256: hash.digest('hex'), version: version.trim(), spans,
  }))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Unable to package transcript.')
  process.exitCode = 1
}
