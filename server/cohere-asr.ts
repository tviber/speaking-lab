import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import { InputError, nonempty, record } from './domain.ts'
import type { Transcriber } from './recordings-worker.ts'

type Timed = { startMs: number; endMs: number; text: string }
type Span = Timed & { words?: Timed[] }
const run = promisify(execFile)
function invalid(): never { throw new InputError('无法核对 Cohere 转录或词时间戳。请使用逐字模式和完整输出。') }

// transcribe.cpp examples/cli/asr.cpp: single-file output prints centiseconds.
// Batch JSONL omits the word rows, so it must not be treated as aligned speech.
function fromCli(output: string) {
  const lines = output.split(/\r?\n/)
  const success = lines.indexOf('run: ok')
  if (success < 0 || !lines[success + 1]?.startsWith('text: ')) invalid()
  let cursor = success + 2
  function table(name: string) {
    const header = lines[cursor++]?.match(/^(segments|words): (\d+)$/)
    if (!header || header[1] !== name || Number(header[2]) > 30_000) invalid()
    const rows = []
    for (let i = 0; i < Number(header[2]); i++) {
      const parts = lines[cursor++]?.match(/^\s*\[\s*(\d+\.\d\d) ->\s*(\d+\.\d\d)\] (.+)$/)
      if (!parts) invalid()
      rows.push({ t0_ms: Math.round(Number(parts[1]) * 1000), t1_ms: Math.round(Number(parts[2]) * 1000), text: parts[3] })
    }
    return rows
  }
  const segments = table('segments')
  const words = table('words')
  if (/^\s*\[/.test(lines[cursor] ?? '')) invalid()
  if (lines[success + 1].slice(6).trim() !== segments.map(s => s.text.trim()).join(' ')) invalid()
  return { segments, words }
}

function rows(value: unknown, limit: number): Timed[] {
  if (!Array.isArray(value) || value.length > limit) invalid()
  let previous = 0
  return value.map(entry => {
    const { t0_ms, t1_ms, text } = record(entry)
    if (typeof t0_ms !== 'number' || typeof t1_ms !== 'number' || !Number.isSafeInteger(t0_ms) ||
        !Number.isSafeInteger(t1_ms) || t0_ms < previous || t1_ms <= t0_ms) invalid()
    previous = t0_ms
    return { startMs: t0_ms, endMs: t1_ms, text: nonempty(text, 12_000) }
  })
}

// Keep coarse native chunks intact if alignment failed; never invent word times.
// When every word matches, smaller groups make speaker review and playback practical.
export function parseCohere(input: unknown): Span[] {
  const data = typeof input === 'string' ? fromCli(input) : record(input)
  const segments = rows(data.segments, 3000)
  const words = rows(data.words, 30_000)
  if (!segments.length) invalid()
  let index = 0, last = 0
  const spans: Span[] = []
  for (const segment of segments) {
    if (segment.startMs < last) invalid()
    last = segment.endMs
    const first = index
    while (index < words.length && words[index].startMs < segment.endMs) {
      if (words[index].startMs < segment.startMs || words[index].endMs > segment.endMs) invalid()
      index++
    }
    const piece = words.slice(first, index)
    if (piece.map(w => w.text).join(' ') !== segment.text ||
        piece.some((w, i) => i > 0 && w.startMs < piece[i - 1].endMs)) {
      spans.push({ ...segment, words: piece })
      continue
    }
    let begin = 0
    for (const [i, word] of piece.entries()) {
      const next = piece[i + 1]
      if (!next || next.startMs - word.endMs >= 1000 || /[.!?]$/.test(word.text) || i - begin >= 19) {
        const group = piece.slice(begin, i + 1)
        spans.push({ startMs: group[0].startMs, endMs: word.endMs, text: group.map(w => w.text).join(' '), words: group })
        begin = i + 1
      }
    }
  }
  if (index !== words.length || spans.length > 3000) invalid()
  return spans
}

async function executable(binary: string) {
  if (binary.includes('/') || binary.includes('\\')) return resolve(binary)
  const name = process.platform === 'win32' && !binary.endsWith('.exe') ? binary + '.exe' : binary
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const file = resolve(dir, name)
    try {
      await access(file, constants.X_OK)
      if ((await stat(file)).isFile()) return file
    } catch { /* try the next absolute PATH entry */ }
  }
  throw new Error('Cannot find transcribe-cli')
}

async function identity(path: string, signal: AbortSignal, model: boolean) {
  const hash = createHash('sha256')
  let header = Buffer.alloc(0)
  for await (const chunk of createReadStream(path, { signal })) {
    if (header.length < 65_536) header = Buffer.concat([header, chunk.subarray(0, 65_536 - header.length)])
    hash.update(chunk)
  }
  const digest = hash.digest('hex').slice(0, 16)
  if (!model) return digest
  // Require an actual Cohere v2 GGUF rather than relying on the filename. The CLI
  // accepts unrelated model families and may otherwise silently ignore --style.
  const architecture = Buffer.concat([Buffer.from('general.architecture'), Buffer.from([8,0,0,0,9,0,0,0,0,0,0,0]), Buffer.from('cohere_v2')])
  if (header.toString('ascii', 0, 4) !== 'GGUF' || !header.includes(architecture)) invalid()
  const variant = header.includes('cohere-transcribe-2.0-nano') ? 'nano' : 'full'
  return 'cohere-2.0-' + variant + ':' + digest
}

export function localCohere(modelPath: string, binary = 'transcribe-cli'): Transcriber {
  const path = resolve(modelPath)
  const cache = new Map<string, { key: string; digest: string }>()
  async function fingerprint(file: string, signal: AbortSignal, model: boolean) {
    const info = await stat(file, { bigint: true })
    if (!info.isFile()) invalid()
    const key = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, model].join(':')
    const cached = cache.get(file)
    if (cached?.key === key) return cached.digest
    const digest = await identity(file, signal, model)
    cache.set(file, { key, digest })
    return digest
  }
  return async (file, signal) => {
    signal.throwIfAborted()
    const cli = await executable(binary)
    const engine = await fingerprint(cli, signal, false)
    const model = await fingerprint(path, signal, true)
    const version = model + ':cli-' + engine + ':en-verbatim-word-v1'
    const { stdout } = await run(cli, ['-m', path, '-l', 'en', '--style', 'verbatim', '--timestamps', 'word', '--threads', '4', resolve(file)], {
      signal, shell: false, maxBuffer: 4 * 1024 * 1024, timeout: 60 * 60_000, killSignal: 'SIGKILL',
    })
    return { version, spans: parseCohere(stdout) }
  }
}
