import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { InputError, nonempty, ownSpeech, record } from './domain.ts'
import { analyzeFluency } from './fluency.ts'
import type { FluencySpan } from './fluency.ts'
import { transaction } from './training-db.ts'
import { MAX_DURATION_MS, MAX_RECORDING_BYTES, makePlayback, playback, writeUpload } from './recordings-media.ts'
import { spansFrom, startQueue } from './recordings-worker.ts'
import type { Transcriber } from './recordings-worker.ts'

export { MAX_RECORDING_BYTES }
type Options = {
  dbPath: string; maxBytes?: number; maxDurationMs?: number
  transcribe?: Transcriber
}
type Row = {
  id: string; createdAt: string; durationMs: number; protocol: string | null; capture: 'headset' | 'duplex'
  status: 'queued' | 'processing' | 'failed' | 'manual' | 'ready'; revision: number
  spans: string; raw: string | null; analysisVersion: string; hash: string
}
const now = () => new Date().toISOString()
const missing = () => new HTTPException(404, { message: '找不到这段录音。' })
const protocols = ['narrative-60s-v1', 'explanation-60s-v1']
function parseSpans(json: string): FluencySpan[] { return JSON.parse(json) }
function summary(row: Row) {
  const { id, createdAt, durationMs, protocol, capture, status, analysisVersion } = row
  return { id, createdAt, durationMs, protocol, capture, status, analysisVersion }
}

export function createRecordingRoutes(options: Options) {
  // Hold a write lock in a separate SQLite file: the OS releases it on a crash.
  // Never run orphan cleanup or reset interrupted work in a second service.
  const db = new DatabaseSync(options.dbPath)
  let lock: DatabaseSync | undefined
  try {
    const dbPath = realpathSync(options.dbPath)
    lock = new DatabaseSync(dbPath + '.media.lock.sqlite')
    lock.exec('PRAGMA busy_timeout=0')
    try { lock.exec('BEGIN IMMEDIATE') } catch {
      throw new Error('Recording storage is busy. Stop the other Speaking Lab service before restarting.')
    }
    return initialize(options, db, lock, dbPath + '.media')
  } catch (error) {
    try { db.close() } finally { lock?.close() }
    throw error
  }
}

function initialize(options: Options, db: DatabaseSync, lock: DatabaseSync, root: string) {
  const { transcribe, maxBytes = MAX_RECORDING_BYTES, maxDurationMs = MAX_DURATION_MS } = options
  mkdirSync(root, { recursive: true, mode: 0o700 })
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS recordings (
      id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL, durationMs INTEGER NOT NULL,
      protocol TEXT, capture TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
      spans TEXT NOT NULL DEFAULT '[]', raw TEXT, analysisVersion TEXT NOT NULL DEFAULT 'manual-v1'
    ) STRICT;
    CREATE TABLE IF NOT EXISTS recording_sessions (
      recording_id TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      spans TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS recording_snapshots ON recording_sessions(recording_id);
  `)
  function status(id: string) {
    return db.prepare('SELECT status FROM recordings WHERE id=?').get(id)?.status as Row['status'] | undefined
  }
  function get(id: string) {
    const item = db.prepare('SELECT * FROM recordings WHERE id=?').get(id) as Row | undefined
    if (!item) throw missing()
    return item
  }
  function detail(id: string) {
    const row = get(id)
    const session = db.prepare('SELECT session_id FROM recording_sessions WHERE recording_id=? ORDER BY rowid DESC LIMIT 1').get(id)
    return { ...summary(row), audioSha256: row.hash, sessionId: session?.session_id ?? null, revision: row.revision,
      spans: parseSpans(row.spans), raw: row.raw ? parseSpans(row.raw) : null }
  }

  // A single local service owns this directory. Recover after process death between a file and DB operation.
  const original = (id: string) => join(root, id + '.source')
  const audio = (id: string) => join(root, id + '.wav')
  function removeFiles(id: string) {
    rmSync(original(id), { force: true })
    rmSync(audio(id), { force: true })
  }
  for (const file of readdirSync(root)) {
    const match = /^([\da-f-]{36})\.(source|wav)$/.exec(file)
    if (match && !status(match[1])) rmSync(join(root, file), { force: true })
  }
  const queue = startQueue(db, audio, transcribe)
  let active = 0
  async function ingest(req: Request) {
    if (active >= 2) throw new HTTPException(429, { message: '正在处理其他录音，请稍后再试。' })
    const params = new URL(req.url).searchParams
    const protocol = params.get('protocol')
    if (protocol !== null && !protocols.includes(protocol)) throw new InputError('不支持的短答类型。')
    const capture = params.get('single') === '1' ? 'headset' : 'duplex'
    const id = randomUUID()
    let stored = false
    active++
    try {
      const { hash, demuxer } = await writeUpload(req, original(id), maxBytes)
      const existing = () => db.prepare('SELECT id, status FROM recordings WHERE hash=?').get(hash) as
        Pick<Row, 'id' | 'status'> | undefined
      const duplicate = existing()
      if (duplicate) return { ...duplicate, duplicate: true }
      const duration = await makePlayback(original(id), audio(id), demuxer, maxDurationMs)
      req.signal.throwIfAborted()
      const state = transcribe ? 'queued' : 'manual'
      const inserted = db.prepare(`INSERT INTO recordings (id, hash, createdAt, durationMs, protocol, capture, status)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(hash) DO NOTHING`).run(id, hash, now(), duration, protocol, capture, state)
      if (!inserted.changes) return { ...existing()!, duplicate: true }
      stored = true
      if (transcribe) queue.wake()
      return { id, duplicate: false, status: state }
    } finally {
      active--
      if (!stored) removeFiles(id)
    }
  }

  function erase(id: string) {
    queue.cancel(id)
    removeFiles(id)
  }
  function deleteSession(sessionId: string) {
    let detached: string | undefined
    const deleted = transaction(db, () => {
      const link = db.prepare('SELECT recording_id FROM recording_sessions WHERE session_id=?').get(sessionId)
      const saved = db.prepare('DELETE FROM sessions WHERE id=?').run(sessionId).changes
      if (link) {
        const id = String(link.recording_id)
        const last = db.prepare(`DELETE FROM recordings WHERE id=? AND NOT EXISTS
          (SELECT 1 FROM recording_sessions WHERE recording_id=?)`).run(id, id)
        if (last.changes) detached = id
      }
      return Boolean(saved)
    })
    if (detached) erase(detached)
    return deleted
  }
  const app = new Hono()
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
    if (error instanceof InputError) return c.json({ error: error.message }, 400)
    if (error instanceof SyntaxError) return c.json({ error: '请检查提交的 JSON。' }, 400)
    return c.json({ error: '录音处理失败，请重试。' }, 500)
  })
  app.get('/', c => {
    const rows = db.prepare('SELECT id,createdAt,durationMs,protocol,capture,status,analysisVersion,spans FROM recordings ORDER BY rowid DESC').all() as Row[]
    return c.json({ maxBytes, maxDurationMs, asr: !!transcribe,
      recordings: rows.map(row => ({ ...summary(row), report: analyzeFluency(parseSpans(row.spans)) })) })
  })
  app.post('/', async c => {
    const result = await ingest(c.req.raw)
    return c.json(result, result.duplicate ? 200 : 201)
  })
  app.get('/session/:sessionId', c => {
    const row = db.prepare('SELECT recording_id, spans FROM recording_sessions WHERE session_id=?').get(c.req.param('sessionId'))
    return c.json({ recordingId: row?.recording_id ?? null, spans: row ? parseSpans(String(row.spans)) : [] })
  })
  app.get('/:id', c => c.json(detail(c.req.param('id'))))
  app.get('/:id/audio', c => {
    const id = c.req.param('id')
    if (!status(id)) throw missing()
    return playback(audio(id), c.req.raw)
  })
  app.put('/:id/spans', bodyLimit({ maxSize: 4 * 1024 * 1024,
    onError: c => c.json({ error: '片段数据过大。' }, 413) }), async c => {
    if (c.req.header('content-type')?.split(';')[0].trim() !== 'application/json') return c.json({ error: '请使用 JSON。' }, 415)
    const input = record(await c.req.json())
    const row = get(c.req.param('id'))
    if (['processing', 'queued'].includes(row.status) || input.revision !== row.revision) {
      return c.json({ error: '录音已变更或仍在处理，请刷新后重试。' }, 409)
    }
    const spans = spansFrom(input.spans, row.durationMs, { original: row.raw ? parseSpans(row.raw) : undefined })
    db.prepare('UPDATE recordings SET spans=?, revision=revision+1 WHERE id=?').run(JSON.stringify(spans), row.id)
    return c.json(detail(row.id))
  })
  app.put('/:id/recognized', bodyLimit({ maxSize: 4 * 1024 * 1024,
    onError: c => c.json({ error: '转录结果过大。' }, 413) }), async c => {
    if (c.req.header('content-type')?.split(';')[0].trim() !== 'application/json') return c.json({ error: '请使用 JSON。' }, 415)
    const incoming = record(await c.req.json())
    const item = get(c.req.param('id'))
    if (incoming.schema !== 'speaking-lab.timed-transcript.v1' || incoming.mode !== 'verbatim') {
      throw new InputError('需要 v1 格式的逐字转录，不导入口语润色稿。')
    }
    if (incoming.audioSha256 !== item.hash) throw new InputError('录音指纹不一致，请核对原文件。')
    const version = nonempty(incoming.version, 140)
    if (item.raw || !['manual', 'failed'].includes(item.status)) {
      return c.json({ error: '已有机器稿或任务正在运行，不覆盖已经保存的证据。' }, 409)
    }
    const spans = spansFrom(incoming.spans, item.durationMs, {
      machineSpeaker: item.capture === 'headset' ? 'user' : 'unknown',
    })
    if (!spans.length) throw new InputError('没有可导入的片段。')
    const json = JSON.stringify(spans)
    db.prepare(`UPDATE recordings SET status='ready', raw=?, analysisVersion=?,
      spans=CASE WHEN revision=0 THEN ? ELSE spans END, revision=revision+1
      WHERE id=?`).run(json, 'edge:verbatim-v1:' + version, json, item.id)
    return c.json(detail(item.id), 201)
  })
  app.post('/:id/retry', c => {
    const item = get(c.req.param('id'))
    if (!transcribe) return c.json({ error: '请先配置本地模型并重启。' }, 503)
    if (!['manual', 'failed'].includes(item.status)) return c.json({ error: '任务正在处理或已经完成。' }, 409)
    db.prepare("UPDATE recordings SET status='queued' WHERE id=?").run(item.id)
    queue.wake()
    return c.json({ id: item.id, status: 'queued' }, 202)
  })
  app.post('/:id/session', c => {
    const row = get(c.req.param('id'))
    if (['queued', 'processing'].includes(row.status) || String(row.revision) !== c.req.query('revision')) {
      return c.json({ error: '请先保存校对并刷新录音。' }, 409)
    }
    const source = parseSpans(row.spans)
    const selected = c.req.query('span')
    const spans = source.filter((s, index) => (selected === undefined || selected === String(index)) &&
      s.speaker === 'user' && !s.overlap &&
      !source.some(t => s !== t && s.startMs < t.endMs && s.endMs > t.startMs))
      .map(({ text, startMs, endMs }) => ({ text, startMs, endMs }))
    if (!spans.length) throw new InputError('请先确认一段没有重叠的本人发言。')
    const transcript = ownSpeech(spans.map(s => s.text).join('\n'))
    const json = JSON.stringify(spans)
    const hash = 'recording:' + row.id + ':' + createHash('sha256').update(json).digest('hex')
    const sessionId = transaction(db, () => {
      const existing = db.prepare('SELECT id FROM sessions WHERE hash=?').get(hash)
      if (existing) return String(existing.id)
      const id = randomUUID()
      db.prepare('INSERT INTO sessions(id,hash,transcript,created_at) VALUES(?,?,?,?)').run(id, hash, transcript, now())
      db.prepare('INSERT INTO recording_sessions VALUES(?,?,?)').run(row.id, id, json)
      return id
    })
    return c.json({ sessionId })
  })
  app.delete('/:id', c => {
    const id = get(c.req.param('id')).id
    transaction(db, () => {
      db.prepare('DELETE FROM sessions WHERE id IN (SELECT session_id FROM recording_sessions WHERE recording_id=?)').run(id)
      db.prepare('DELETE FROM recordings WHERE id=?').run(id)
    })
    erase(id)
    return c.body(null, 204)
  })
  async function close() {
    try { await queue.close() } finally { lock.close() }
  }
  return Object.assign(app, { ingest, status, deleteSession, close })
}
