import type { Database } from 'bun:sqlite'
import type { Attempt, Evidence, Goal, GoalKind, Source, Theme } from '../../../packages/protocol/index.ts'

export function initTraining(db: Database) {
  db.exec('PRAGMA foreign_keys = ON')
  db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS samples (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL UNIQUE,
      text TEXT NOT NULL, createdAt TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS goals (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL COLLATE NOCASE,
      kind TEXT NOT NULL CHECK (kind IN ('grammar','collocation','chunk')),
      theme TEXT NOT NULL CHECK (theme IN ('past','frequency','motion','ability','general')),
      UNIQUE (kind, name)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS evidence (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, goalId TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
      sampleId TEXT REFERENCES samples(id) ON DELETE CASCADE, recordingId TEXT, transcriptId TEXT, segmentId TEXT,
      startMs INTEGER, endMs INTEGER, quote TEXT NOT NULL, target TEXT NOT NULL, createdAt TEXT NOT NULL,
      CHECK ((sampleId IS NOT NULL AND recordingId IS NULL AND transcriptId IS NULL AND segmentId IS NULL
              AND startMs IS NULL AND endMs IS NULL)
          OR (sampleId IS NULL AND recordingId IS NOT NULL AND transcriptId IS NOT NULL AND segmentId IS NOT NULL
              AND startMs IS NOT NULL AND endMs IS NOT NULL AND startMs >= 0 AND endMs > startMs)),
      UNIQUE (sampleId, goalId, quote, target),
      UNIQUE (transcriptId, segmentId, goalId, quote, target)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS evidence_by_recording ON evidence(recordingId);
    CREATE INDEX IF NOT EXISTS evidence_by_goal ON evidence(goalId, seq DESC);

    CREATE TABLE IF NOT EXISTS attempts (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, goalId TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
      evidenceId TEXT NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
      practicedAt TEXT NOT NULL, dueAt TEXT NOT NULL, prompt TEXT NOT NULL,
      response TEXT, answeredAt TEXT, outcome TEXT CHECK (outcome IN ('independent','prompted','incorrect','not_observed')),
      CHECK ((response IS NULL AND answeredAt IS NULL AND outcome IS NULL)
          OR (response IS NOT NULL AND answeredAt IS NOT NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS attempts_by_goal ON attempts(goalId, seq DESC);
    CREATE INDEX IF NOT EXISTS attempts_by_evidence ON attempts(evidenceId);
    CREATE UNIQUE INDEX IF NOT EXISTS pending_per_goal ON attempts(goalId) WHERE outcome IS NULL;
  `))()
}

// Run inside the source deletion transaction. Never leave an orphan quote or assessment.
function prune(db: Database, ids: { goalId: string }[]) {
  const remove = db.query('DELETE FROM goals WHERE id=? AND NOT EXISTS (SELECT 1 FROM evidence WHERE goalId=goals.id)')
  for (const { goalId } of ids) remove.run(goalId)
}

export function deleteRecordingEvidence(db: Database, recordingId: string) {
  const ids = db.query<{ goalId: string }, [string]>('SELECT DISTINCT goalId FROM evidence WHERE recordingId=?').all(recordingId)
  db.query('DELETE FROM evidence WHERE recordingId=?').run(recordingId)
  prune(db, ids)
}

export function deleteSample(db: Database, id: string) {
  return db.transaction(() => {
    const ids = db.query<{ goalId: string }, [string]>('SELECT DISTINCT goalId FROM evidence WHERE sampleId=?').all(id)
    const removed = db.query('DELETE FROM samples WHERE id=?').run(id)
    prune(db, ids)
    return removed.changes
  })()
}

export type GoalRow = {
  seq: number; id: string; kind: GoalKind; name: string; theme: Theme
  dueAt: string | null; attemptId: string | null; answeredAt: string | null
  evidenceCount: number; sessionCount: number
}

const goalsSql = `SELECT g.*, a.id AS attemptId, a.dueAt, a.answeredAt,
  (SELECT COUNT(*) FROM evidence WHERE goalId=g.id) AS evidenceCount,
  (SELECT COUNT(DISTINCT coalesce(recordingId,sampleId)) FROM evidence WHERE goalId=g.id) AS sessionCount
  FROM goals g LEFT JOIN attempts a ON a.goalId=g.id AND a.outcome IS NULL`

export function goalsPage(db: Database, cursor: number, limit: number) {
  return db.query<GoalRow, [number, number]>(goalsSql + ' WHERE g.seq < ? ORDER BY g.seq DESC LIMIT ?').all(cursor, limit)
}

export function findGoal(db: Database, id: string) {
  return db.query<GoalRow, [string]>(goalsSql + ' WHERE g.id=?').get(id)
}

export function presentGoal(row: GoalRow, now: string): Goal {
  const { id, dueAt, attemptId, name, kind, theme, evidenceCount, sessionCount } = row
  if (dueAt && dueAt <= now && !row.answeredAt) return { id, dueAt, attemptId, status: 'ready' }
  const status = row.answeredAt ? 'submitted' : dueAt ? 'waiting' : 'practice'
  return { id, dueAt, attemptId, status, name, kind, theme, evidenceCount, sessionCount }
}

export function recentEvidence(db: Database, goalId: string): Evidence[] {
  type Row = Omit<Evidence, 'source'> & { sampleId: string | null; transcriptId: string; segmentId: string }
  const rows = db.query<Row, [string]>(`
    SELECT id, sampleId, recordingId, transcriptId, segmentId, startMs, endMs, quote, target, createdAt
    FROM evidence WHERE goalId=? ORDER BY seq DESC LIMIT 50`).all(goalId)
  return rows.map(({ sampleId, transcriptId, segmentId, ...snapshot }) => {
    const source: Source = sampleId ? { type: 'text', id: sampleId } : { type: 'segment', id: segmentId, transcriptId }
    return { ...snapshot, source }
  })
}

const attemptSql = `SELECT a.id,a.dueAt,a.prompt,a.response,a.outcome,e.quote,e.target
  FROM attempts a JOIN evidence e ON a.evidenceId=e.id`

export function findAttempt(db: Database, id: string) {
  return db.query<Attempt, [string]>(attemptSql + ' WHERE a.id=?').get(id)
}

export function results(db: Database, goalId: string) {
  const history = db.query<Attempt, [string]>(attemptSql +
    ' WHERE a.goalId=? AND a.outcome IS NOT NULL ORDER BY a.seq DESC LIMIT 50').all(goalId)
  const summary = db.query<{ total: number; observed: number; independent: number }, [string]>(`
    SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE outcome <> 'not_observed') AS observed,
      COUNT(*) FILTER (WHERE outcome = 'independent') AS independent
    FROM attempts WHERE goalId=? AND outcome IS NOT NULL`).get(goalId)!
  return { history, summary }
}
