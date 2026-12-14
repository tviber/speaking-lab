import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export function acquireDataLock(dataDir: string) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  // The OS releases SQLite's lock even if the process dies without a clean shutdown.
  const lock = new Database(join(dataDir, 'owner.sqlite'))
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
  } catch {
    lock.close()
    throw new Error('Another Speaking Lab process is already using this data directory.')
  }
  return () => lock.close()
}

export const dbName = 'lab-v3.sqlite'
const applicationId = 0x53504c33
export function openDatabase(dataDir: string) {
  const path = join(dataDir, dbName), media = join(dataDir, 'media')
  const hasMedia = () => existsSync(media) && readdirSync(media).some(name => /\.(?:source|mp3)$/.test(name))
  if (!existsSync(path) && hasMedia())
    throw new Error('Database is missing but finalized media exists. Restore the matching backup before starting.')
  const db = new Database(path, { strict: true })
  try {
    const id = db.query('PRAGMA application_id').values()[0]?.[0]
    const version = db.query('PRAGMA user_version').values()[0]?.[0]
    const isEmpty = !db.query("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get()
    if (isEmpty && hasMedia()) throw new Error('Database is empty but finalized media exists. Restore the matching backup.')
    if (id !== applicationId && !(id === 0 && version === 0 && isEmpty) || id === applicationId && version !== 1)
      throw new Error('Unexpected database format. Use a new SPEAKING_DATA_DIR; old versions are not migrated.')
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1500; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL')
    if (isEmpty) db.exec(`PRAGMA application_id=${applicationId}; PRAGMA user_version=1`)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
