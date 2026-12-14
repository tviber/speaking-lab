import type { DatabaseSync } from 'node:sqlite'

export function transaction<T>(db: DatabaseSync, work: () => T) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// Legacy cards are still editable through the original API. Mirror only their
// immutable evidence, reading results from cards so there is one source of truth.
export function migrateTraining(db: DatabaseSync) {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000')
  transaction(db, () => {
    db.exec('CREATE TABLE IF NOT EXISTS training_schema (version INTEGER PRIMARY KEY) STRICT')
    const row = db.prepare('SELECT max(version) AS version FROM training_schema').get()
    if (row?.version === 1) return
    if (row?.version != null) throw new Error('Unsupported training database version')
    db.exec(`
      CREATE TABLE training_goals (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('simple_past','grammar','collocation','chunk')),
        name TEXT NOT NULL COLLATE NOCASE, theme TEXT NOT NULL,
        UNIQUE(kind, name)
      ) STRICT;
      CREATE TABLE training_evidence (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        goal_id TEXT NOT NULL REFERENCES training_goals(id) ON DELETE CASCADE,
        quote TEXT NOT NULL, target TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE(session_id, goal_id, quote, target)
      ) STRICT;
      CREATE INDEX training_evidence_goal ON training_evidence(goal_id, created_at);
      CREATE TRIGGER training_remove_orphans AFTER DELETE ON training_evidence
      BEGIN
        DELETE FROM training_goals WHERE id=OLD.goal_id AND NOT EXISTS
          (SELECT 1 FROM training_evidence WHERE goal_id=OLD.goal_id);
      END;
      CREATE TABLE training_attempts (
        id TEXT PRIMARY KEY, evidence_id TEXT NOT NULL REFERENCES training_evidence(id) ON DELETE CASCADE,
        goal_id TEXT NOT NULL REFERENCES training_goals(id) ON DELETE CASCADE,
        practiced_at TEXT NOT NULL, due_at TEXT NOT NULL, prompt TEXT NOT NULL,
        response TEXT, submitted_at TEXT, outcome TEXT
          CHECK(outcome IN ('independent','prompted','incorrect','not_observed'))
      ) STRICT;
      CREATE UNIQUE INDEX training_one_pending ON training_attempts(goal_id) WHERE outcome IS NULL;
      CREATE INDEX training_attempt_history ON training_attempts(goal_id, practiced_at);
      INSERT INTO training_goals SELECT 'past-v1','simple_past','一般过去时','past'
        WHERE EXISTS (SELECT 1 FROM cards);
      INSERT INTO training_evidence SELECT 'v1:' || session_id, session_id, 'past-v1',
        quote, correction, created_at FROM cards;
      CREATE TRIGGER training_import_cards AFTER INSERT ON cards BEGIN
        INSERT INTO training_goals VALUES ('past-v1','simple_past','一般过去时','past')
          ON CONFLICT DO NOTHING;
        INSERT INTO training_evidence VALUES ('v1:' || NEW.session_id, NEW.session_id, 'past-v1',
          NEW.quote, NEW.correction, NEW.created_at) ON CONFLICT DO NOTHING;
      END;
      CREATE VIEW training_history AS
        SELECT goal_id, practiced_at, submitted_at, outcome, 'training' AS source
          FROM training_attempts WHERE outcome IS NOT NULL
        UNION ALL
        SELECT 'past-v1', practiced_at, submitted_at, outcome, 'v1'
          FROM cards WHERE outcome IS NOT NULL;
      INSERT INTO training_schema VALUES(1);
    `)
  })
}
