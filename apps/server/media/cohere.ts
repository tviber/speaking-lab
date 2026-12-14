import { resolve } from 'node:path'
import type { Span, Word } from '../../../packages/protocol/index.ts'
import { run } from './files.ts'

function invalid(): never { throw Error('Missing or invalid Cohere verbatim result') }

// transcribe.cpp 0.6: only its single-file CLI report includes both word and segment tables.
export function parseCohere(output: string): Pick<Span, 'startMs' | 'endMs' | 'text' | 'words'>[] {
  const lines = output.split(/\r?\n/)
  let cursor = lines.indexOf('run: ok')
  if (cursor < 0) invalid()
  const full = lines[++cursor]
  cursor++
  function table(label: string, limit: number) {
    const header = lines[cursor++]?.split(': ')
    if (header?.[0] !== label || !/^\d+$/.test(header[1]) || Number(header[1]) > limit) invalid()
    const rows: Word[] = []
    for (let i = 0; i < Number(header[1]); i++) {
      const row = lines[cursor++]?.match(/^\s*\[\s*(\d+\.\d{2}) ->\s*(\d+\.\d{2})\] (.+)$/)
      if (!row) invalid()
      const startMs = Math.round(+row[1] * 1000), endMs = Math.round(+row[2] * 1000)
      if (!row[3].trim() || startMs >= endMs || startMs < (rows.at(-1)?.startMs ?? 0)) invalid()
      rows.push({ startMs, endMs, text: row[3].trim() })
    }
    return rows
  }
  const segments = table('segments', 3000)
  const words = table('words', 30_000)
  if (!segments.length || full !== 'text: ' + segments.map(s => s.text).join(' ') || /^\s*\[/.test(lines[cursor] ?? '')) invalid()
  let offset = 0, end = 0
  const spans = []
  for (const segment of segments) {
    if (segment.startMs < end) invalid()
    end = segment.endMs
    const start = offset
    while (offset < words.length && words[offset].startMs < end) {
      const word = words[offset++]
      if (word.startMs < segment.startMs || word.endMs > end) invalid()
    }
    const part = words.slice(start, offset)
    if (part.map(w => w.text).join(' ') !== segment.text || part.some((w, i) => w.startMs < part[i-1]?.endMs)) {
      spans.push({ ...segment, words: part })
      continue
    }
    let from = 0
    for (const [i, word] of part.entries()) {
      const next = part[i+1]
      if (next && next.startMs - word.endMs < 1000 && !/[.!?]$/.test(word.text) && i - from < 19) continue
      const group = part.slice(from, i + 1)
      spans.push({ startMs: group[0].startMs, endMs: word.endMs, text: group.map(w => w.text).join(' '), words: group })
      from = i + 1
    }
  }
  if (offset !== words.length || spans.length > 3000) invalid()
  return spans
}

export async function digest(path: string, signal?: AbortSignal) {
  const hash = new Bun.CryptoHasher('sha256')
  for await (const chunk of Bun.file(path).stream()) {
    signal?.throwIfAborted()
    hash.update(chunk)
  }
  return hash.digest('hex')
}

export async function transcribe(wav: string, modelPath: string, binary: string, signal: AbortSignal) {
  const cli = Bun.which(binary)
  if (!cli) throw Error('Missing transcribe-cli')
  const path = resolve(modelPath)
  const header = await Bun.file(path).slice(0, 65536).text()
  const architecture = 'general.architecture\x08\0\0\0\x09\0\0\0\0\0\0\0cohere_v2'
  if (!header.startsWith('GGUF') || !header.includes(architecture)) invalid()
  const model = header.includes('cohere-transcribe-2.0-nano') ? 'cohere-2.0-nano' : 'cohere-2.0'
  const gguf = await digest(path, signal), executable = await digest(cli, signal)
  const version = [gguf.slice(0, 24), executable.slice(0, 24), 'en-verbatim-word-v1'].join(':')
  const output = await run([cli, '-m', path, '-l', 'en', '--style', 'verbatim', '--timestamps', 'word',
    '--threads', '1', resolve(wav)], signal, 3600_000)
  return { engine: 'transcribe.cpp', model, version, spans: parseCohere(output) }
}
