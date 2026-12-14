import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { RUBRIC, fingerprint, retestPrompt } from './domain.ts'
import type { Assessment, Evidence, Outcome } from './domain.ts'

export type Session = { id: string; transcript: string; created_at: string }
export type Card = Evidence & {
  session_id: string; created_at: string; practiced_at: string | null; due_at: string | null
  prompt: string; response: string | null; submitted_at: string | null; outcome: Outcome | null
  source: 'manual' | 'ai_reviewed'; model: string | null; rubric: string
}

const row = <T>(value: unknown) => value as T | undefined

export function createStore(path: string) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, transcript TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS assessments (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      result TEXT NOT NULL, model TEXT NOT NULL, rubric TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS cards (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      quote TEXT NOT NULL, correction TEXT NOT NULL, created_at TEXT NOT NULL,
      practiced_at TEXT, due_at TEXT, prompt TEXT NOT NULL, response TEXT, submitted_at TEXT,
      outcome TEXT CHECK (outcome IN ('independent', 'prompted', 'incorrect', 'not_observed')),
      source TEXT NOT NULL CHECK (source IN ('manual', 'ai_reviewed')), model TEXT, rubric TEXT NOT NULL
    ) STRICT;
  `)

  const card = (id: string) => row<Card>(db.prepare('SELECT * FROM cards WHERE session_id = ?').get(id))
  const session = (id: string) => row<Session>(db.prepare('SELECT id, transcript, created_at FROM sessions WHERE id = ?').get(id))
  const assessment = (id: string) => {
    const saved = row<{ result: string; model: string; rubric: string }>(
      db.prepare('SELECT result, model, rubric FROM assessments WHERE session_id = ?').get(id),
    )
    return saved && { result: JSON.parse(saved.result) as Assessment, model: saved.model, rubric: saved.rubric }
  }
  return {
    database: db,
    close: () => db.close(),
    session,
    card,
    assessment,
    list(time: string) {
      return db.prepare(`
        SELECT s.id, s.created_at, substr(s.transcript, 1, 130) AS excerpt, c.due_at, c.outcome,
          CASE WHEN c.outcome IS NOT NULL THEN 'completed' WHEN c.response IS NOT NULL THEN 'submitted'
            WHEN c.due_at <= ? THEN 'ready' WHEN c.practiced_at IS NOT NULL THEN 'waiting'
            WHEN c.session_id IS NOT NULL THEN 'practice' ELSE 'imported' END AS status
        FROM sessions s LEFT JOIN cards c ON c.session_id = s.id ORDER BY s.created_at DESC, s.rowid DESC
      `).all(time)
    },
    add(transcript: string, time: string) {
      const hash = fingerprint(transcript)
      const id = randomUUID()
      const { changes } = db.prepare(
        'INSERT INTO sessions VALUES (?, ?, ?, ?) ON CONFLICT(hash) DO NOTHING',
      ).run(id, hash, transcript, time)
      const saved = row<Session>(db.prepare(
        'SELECT id, transcript, created_at FROM sessions WHERE hash = ?',
      ).get(hash))!
      return { session: saved, duplicate: changes === 0 }
    },
    saveAssessment(id: string, result: Assessment, model: string, time: string) {
      db.prepare(
        'INSERT INTO assessments VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id) DO NOTHING',
      ).run(id, JSON.stringify(result), model, RUBRIC, time)
      return assessment(id)!
    },
    makeCard(id: string, evidence: Evidence, time: string) {
      const saved = assessment(id)
      const suggested = saved?.result.status === 'issue' ? saved.result.evidence : undefined
      const assisted = suggested?.quote === evidence.quote && suggested?.correction === evidence.correction
      const hash = row<{ hash: string }>(db.prepare('SELECT hash FROM sessions WHERE id = ?').get(id))!.hash
      db.prepare(`INSERT INTO cards (session_id, quote, correction, created_at, prompt, source, model, rubric)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_id) DO NOTHING`).run(
        id, evidence.quote, evidence.correction, time, retestPrompt(hash), assisted ? 'ai_reviewed' : 'manual',
        assisted ? saved!.model : null, RUBRIC,
      )
      return card(id)!
    },
    practice(id: string, date: string, due: string) {
      db.prepare('UPDATE cards SET practiced_at = ?, due_at = ? WHERE session_id = ? AND practiced_at IS NULL')
        .run(date, due, id)
      return card(id)!
    },
    recordRetest(id: string, response: string, date: string) {
      db.prepare('UPDATE cards SET response = ?, submitted_at = ? WHERE session_id = ? AND response IS NULL')
        .run(response, date, id)
      return card(id)!
    },
    outcome(id: string, value: Outcome) {
      db.prepare('UPDATE cards SET outcome = ? WHERE session_id = ? AND response IS NOT NULL AND outcome IS NULL')
        .run(value, id)
      return card(id)!
    },
    delete(id: string) {
      return db.prepare('DELETE FROM sessions WHERE id = ?').run(id).changes > 0
    },
  }
}

export type Store = ReturnType<typeof createStore>
