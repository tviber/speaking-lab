import type { Database } from 'bun:sqlite'
import type { Metric, Recording, Segment, Span, Transcript } from '../../../packages/protocol/index.ts'
import { analyzeFluency } from '../../../packages/core/fluency.ts'
import { readSpans, reject, span, text } from './validate.ts'

type Row = Omit<Recording, 'metric'> & { metric: string | null; seq: number }
type Revision = Omit<Transcript, 'metric'> & { metric: string; pauses: string }
type SegmentRow = { id: string; data: string }
const segment = (row: SegmentRow): Segment => ({ ...JSON.parse(row.data), id: row.id })
function summary({ seq, metric, ...row }: Row): Recording {
  return { ...row, metric: metric ? JSON.parse(metric) : null }
}
function details({ metric, pauses, ...row }: Revision): Transcript {
  return { ...row, metric: { ...JSON.parse(metric), pauses: JSON.parse(pauses) } }
}
function parameters(metric: Metric) {
  return [JSON.stringify({ ...metric, pauses: [] }), JSON.stringify(metric.pauses)] as const
}
const metadata = 'id,engine,model,version,revision,createdAt,metric,pauses'
const recording = `SELECT r.rowid AS seq,r.id,r.name,r.createdAt,r.capture,r.task,r.sha256,r.durationMs,r.status,r.error,
  t.id AS transcriptId,t.metric FROM recordings r`
const latest = recording + ' LEFT JOIN transcripts t ON t.id=r.transcriptId'
type Pagination = { offset: number; limit: number }

export function mediaStore(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS recordings (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, createdAt TEXT NOT NULL, sha256 TEXT NOT NULL UNIQUE,
      format TEXT NOT NULL, capture TEXT NOT NULL, task TEXT, durationMs INTEGER, transcriptId TEXT,
      status TEXT NOT NULL CHECK(status IN ('queued','processing','ready','failed')), error TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS media_queue ON recordings(status);
    CREATE INDEX IF NOT EXISTS media_task ON recordings(task,capture);
    CREATE TABLE IF NOT EXISTS transcripts (
      id TEXT PRIMARY KEY, recordingId TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
      engine TEXT NOT NULL, model TEXT NOT NULL, version TEXT NOT NULL, createdAt TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, metric TEXT NOT NULL, pauses TEXT NOT NULL,
      UNIQUE(recordingId,engine,model,version)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS segments (
      id TEXT PRIMARY KEY, transcriptId TEXT NOT NULL REFERENCES transcripts(id) ON DELETE CASCADE,
      startMs INTEGER NOT NULL, endMs INTEGER NOT NULL, original TEXT, reviewed TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS media_timeline ON segments(transcriptId,startMs,id);
  `)

  function get(id: string) {
    const row = db.query<Row, [string]>(latest + ' WHERE r.id=?').get(id)
    if (!row) reject('找不到录音。', 404)
    return summary(row)
  }
  function transcript(id: string, tid: string) {
    const row = db.query<Revision, [string, string]>(`SELECT ${metadata} FROM transcripts WHERE recordingId=? AND id=?`).get(id, tid)
    if (!row) reject('找不到该版本的转录。', 404)
    return details(row)
  }
  function detail(id: string) {
    const result = get(id)
    const transcripts = db.query<Revision, [string]>(`SELECT ${metadata} FROM transcripts
      WHERE recordingId=? ORDER BY rowid DESC`).all(id).map(details)
    return { ...result, metric: transcripts[0]?.metric ?? null, transcripts }
  }
  function list({ offset, limit }: Pagination) {
    const items = db.query<Row, [number, number]>(latest + ' WHERE r.rowid < ? ORDER BY r.rowid DESC LIMIT ?')
      .all(offset || Number.MAX_SAFE_INTEGER, limit + 1)
    return { next: items.length > limit ? String(items[limit - 1].seq) : null, items: items.slice(0, limit).map(summary) }
  }
  function timeline(raw: boolean) {
    // Original times and text are immutable, even if later edits reorder the reviewed timeline.
    return raw
      ? "SELECT id,original AS data FROM segments WHERE transcriptId=? AND original IS NOT NULL ORDER BY json_extract(original,'$.startMs'),id"
      : 'SELECT id,reviewed AS data FROM segments WHERE transcriptId=? ORDER BY startMs,id'
  }
  function exportTranscript(id: string, tid: string, raw: boolean) {
    const { engine, model, version, revision } = transcript(id, tid)
    const { sha256 } = get(id)
    const rows = db.query<SegmentRow, [string]>(timeline(raw)).all(tid)
    return {
      sha256, engine, model, version, mode: raw ? 'verbatim' : 'reviewed', revision: raw ? 0 : revision,
      spans: rows.map(row => JSON.parse(row.data) as Span),
    }
  }
  function segments(id: string, tid: string, raw: boolean, { offset, limit }: Pagination) {
    transcript(id, tid)
    const rows = db.query<SegmentRow, [string, number, number]>(timeline(raw) + ' LIMIT ? OFFSET ?').all(tid, limit + 1, offset)
    return { items: rows.slice(0, limit).map(segment), next: rows.length > limit ? String(offset + limit) : null }
  }
  function resolveSegment(id: string, transcriptId: string) {
    const row = db.query<SegmentRow & { recordingId: string; collision: number }, [string, string]>(`
      SELECT s.id,s.reviewed AS data,t.recordingId,EXISTS (
        SELECT 1 FROM segments b WHERE b.transcriptId=s.transcriptId AND b.id<>s.id
        AND b.startMs<s.endMs AND b.endMs>s.startMs
      ) AS collision FROM segments s JOIN transcripts t ON s.transcriptId=t.id WHERE s.id=? AND s.transcriptId=?`)
      .get(id, transcriptId)
    if (!row) return null
    const { text, speaker, overlap, startMs, endMs } = segment(row)
    return { id, text, speaker, overlap: overlap || !!row.collision, recordingId: row.recordingId, startMs, endMs }
  }
  function insert(tid: string, s: Span, original: boolean) {
    const data = JSON.stringify(s)
    const id = crypto.randomUUID()
    db.query('INSERT INTO segments(id,transcriptId,startMs,endMs,original,reviewed) VALUES(?,?,?,?,?,?)')
      .run(id, tid, s.startMs, s.endMs, original ? data : null, data)
    return id
  }
  function checkBudget(tid: string) {
    // Bound even a transcript grown one edit at a time. Reserve room for the JSON envelope.
    const bytes = db.query<{ n: number }, [string]>(
      'SELECT sum(length(CAST(reviewed AS BLOB)) + 1) AS n FROM segments WHERE transcriptId=?'
    ).get(tid)!.n
    if (bytes > 8 * 1024 * 1024 - 8192) reject('转录内容超出 8 MiB 限制。', 413)
  }
  const importTranscript = db.transaction((id: string, input: Record<string, unknown>) => {
    const item = get(id)
    if (!item.durationMs) reject('请等待音频解码完成。', 409)
    if (input.sha256 !== item.sha256) reject('转录指纹与原始录音不符。')
    if (input.mode !== undefined && input.mode !== 'verbatim') reject('请提供逐字转录。')
    const engine = text(input.engine), model = text(input.model), version = text(input.version)
    if (db.query('SELECT 1 FROM transcripts WHERE recordingId=? AND engine=? AND model=? AND version=?')
      .get(id, engine, model, version)) reject('同一引擎和模型版本的原稿已存在。', 409)
    if (db.query('SELECT 1 FROM transcripts WHERE recordingId=? LIMIT 1 OFFSET 19').get(id))
      reject('此录音已保存 20 个转录版本。', 409)
    const spans = readSpans(input.spans, item.durationMs, item.capture === 'headset' ? 'user' : 'unknown', engine === 'manual')
    const tid = crypto.randomUUID()
    db.query(`INSERT INTO transcripts(id,recordingId,engine,model,version,createdAt,metric,pauses)
      VALUES(?,?,?,?,?,?,?,?)`).run(tid, id, engine, model, version, new Date().toISOString(), ...parameters(analyzeFluency(spans)))
    for (const s of spans) insert(tid, s, true)
    checkBudget(tid)
    db.query('UPDATE recordings SET transcriptId=? WHERE id=?').run(tid, id)
    return transcript(id, tid)
  })

  const edit = db.transaction((id: string, tid: string, sid: string | null, input: Record<string, unknown>) => {
    const current = transcript(id, tid)
    if (current.revision !== input.revision) reject('转录已有更新，请刷新后重新核对。', 409)
    const duration = get(id).durationMs!
    const old = sid && db.query<SegmentRow, [string, string]>('SELECT id,reviewed AS data FROM segments WHERE id=? AND transcriptId=?').get(sid, tid)
    if (sid && !old) reject('找不到片段。', 404)
    const was = old ? segment(old) : null
    const value = span({ ...was, ...input }, duration)
    if (was) {
      if (value.text === was.text && value.startMs === was.startMs && value.endMs === was.endMs) value.words = was.words
      db.query('UPDATE segments SET startMs=?,endMs=?,reviewed=? WHERE id=?').run(value.startMs, value.endMs, JSON.stringify(value), was.id)
    } else {
      if (db.query('SELECT 1 FROM segments WHERE transcriptId=? LIMIT 1 OFFSET 2999').get(tid)) reject('片段数量超限。', 409)
      sid = insert(tid, value, false)
    }
    checkBudget(tid)
    const rows = db.query<SegmentRow, [string]>('SELECT id,reviewed AS data FROM segments WHERE transcriptId=? ORDER BY startMs,id').all(tid)
    const metric = analyzeFluency(rows.map(segment))
    db.query('UPDATE transcripts SET revision=revision+1,metric=?,pauses=? WHERE id=?').run(...parameters(metric), tid)
    return { transcript: transcript(id, tid), segment: { ...value, id: sid! } }
  })

  function trend(id: string, tid?: string) {
    const sample = get(id)
    const selected = tid ?? sample.transcriptId
    if (!selected || !sample.task || sample.capture === 'unknown') return []
    const { engine, model, version, metric } = transcript(id, selected)
    if (!metric || metric.wpm === null || [engine, model, version].some(v => v.toLowerCase() === 'unknown')) return []
    // Compare exactly the selected ASR variant even if it is no longer that recording's newest.
    return db.query<Row, [string,string,string,string,string,string,number,number]>(recording + ` JOIN transcripts t ON t.recordingId=r.id
      WHERE r.task=? AND r.capture=? AND t.engine=? AND t.model=? AND t.version=?
      AND json_extract(t.metric,'$.version')=? AND json_extract(t.metric,'$.thresholdMs')=?
      AND json_extract(t.metric,'$.wpm') IS NOT NULL AND (json_extract(t.metric,'$.pausesPer100') IS NULL)=?
      ORDER BY r.rowid DESC LIMIT 60`).all(sample.task, sample.capture, engine, model, version, metric.version,
        metric.thresholdMs, Number(metric.pausesPer100 === null)).map(summary).reverse()
  }
  return { get, detail, list, trend, segments, edit, importTranscript, exportTranscript, resolveSegment }
}
