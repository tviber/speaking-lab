import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { DatabaseSync } from 'node:sqlite'
import { InputError, nonempty, record } from './domain.ts'
import type { FluencySpan } from './fluency.ts'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../scripts/transcribe.py', import.meta.url))

export type Transcriber = (file: string, signal: AbortSignal) => Promise<unknown>
export function localWhisper(modelPath: string, python = 'python3'): Transcriber {
  return async (file, signal) => {
    const { stdout } = await run(python, [script, modelPath, file], {
      signal, maxBuffer: 4 * 1024 * 1024, timeout: 60 * 60_000, killSignal: 'SIGKILL',
    })
    return JSON.parse(stdout)
  }
}

function segment(value: unknown, duration: number) {
  const { startMs, endMs, text } = record(value)
  if (typeof startMs !== 'number' || !Number.isSafeInteger(startMs) || startMs < 0 ||
      typeof endMs !== 'number' || !Number.isSafeInteger(endMs) || endMs <= startMs || endMs > duration) {
    throw new InputError('请核对片段起止时间，不能超出录音范围。')
  }
  return { startMs, endMs, text: nonempty(text, 12_000).replace(/\r\n?/g, '\n') }
}

export function spansFrom(value: unknown, duration: number, options: {
  machineSpeaker?: 'user' | 'unknown'
  original?: FluencySpan[]
}): FluencySpan[] {
  if (!Array.isArray(value) || value.length > 3000) throw new InputError('片段数量不正确。')
  const key = (s: ReturnType<typeof segment>) => JSON.stringify([s.startMs, s.endMs, s.text])
  const timings = new Map(options.original?.map(s => [key(s), s.words]))
  return value.map((part): FluencySpan => {
    const input = record(part)
    const span = segment(input, duration)
    const speaker = options.machineSpeaker ?? input.speaker
    if (speaker !== 'user' && speaker !== 'assistant' && speaker !== 'unknown') throw new InputError('请选择说话人。')
    if (input.overlap !== undefined && typeof input.overlap !== 'boolean') throw new InputError('重叠标记不正确。')
    // Edited text/times must not silently inherit stale word alignment or client-supplied words.
    const words = options.machineSpeaker && Array.isArray(input.words)
      ? input.words.map(w => segment(w, duration)) : timings.get(key(span))
    return { ...span, speaker, overlap: input.overlap === true, words }
  }).sort((a, b) => a.startMs - b.startMs)
}

export function startQueue(db: DatabaseSync, audioPath: (id: string) => string, transcribe?: Transcriber) {
  let closed = false
  let current: { id: string; controller: AbortController } | undefined
  let running: Promise<void> | undefined
  db.exec("UPDATE recordings SET status='queued' WHERE status='processing'")

  async function drain() {
    while (!closed) {
      const job = db.prepare("SELECT * FROM recordings WHERE status='queued' ORDER BY rowid LIMIT 1").get()
      if (!job) return
      const id = String(job.id)
      const controller = new AbortController()
      current = { id, controller }
      db.prepare("UPDATE recordings SET status='processing' WHERE id=?").run(id)
      try {
        if (!transcribe) throw new Error('ASR not configured')
        const result = record(await transcribe(audioPath(id), controller.signal))
        if (closed || controller.signal.aborted) continue
        const version = nonempty(result.version, 200)
        const raw = spansFrom(result.spans, Number(job.durationMs), {
          machineSpeaker: job.capture === 'headset' ? 'user' : 'unknown',
        })
        if (!raw.length) throw new Error('Empty result')
        const json = JSON.stringify(raw)
        db.prepare(`UPDATE recordings SET status='ready', raw=?, analysisVersion=?,
          spans=CASE WHEN revision=0 THEN ? ELSE spans END, revision=revision+1
          WHERE id=? AND status='processing' AND raw IS NULL`).run(json, version, json, id)
      } catch {
        if (!closed) db.prepare("UPDATE recordings SET status='failed' WHERE id=? AND status='processing'").run(id)
      } finally {
        current = undefined
      }
    }
  }

  function wake() {
    if (closed || running) return
    running = drain().finally(() => { running = undefined })
  }
  wake()
  return {
    wake,
    cancel(id: string) { if (current?.id === id) current.controller.abort() },
    async close() {
      closed = true
      current?.controller.abort()
      await running
      db.close()
    },
  }
}
