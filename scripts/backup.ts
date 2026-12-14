import { cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { acquireDataLock, dbName, openDatabase } from '../apps/server/storage.ts'

const output = process.argv[2]
if (!output || process.argv.length !== 3) throw new Error('Usage: bun run backup /path/to/new-backup-directory')
const from = resolve(Bun.env.SPEAKING_DATA_DIR || '.speaking-lab-v3')
const to = resolve(output)
if (!relative(from,to).startsWith('..' + (process.platform === 'win32' ? '\\' : '/')))
  throw new Error('Choose a backup location outside the live data directory.')
if (!await Bun.file(join(from,dbName)).exists()) throw new Error('No v3 database found.')
await mkdir(dirname(to), { mode: 0o700, recursive: true })
const temp = await mkdtemp(join(dirname(to), '.speaking-backup-'))
let unlock: (() => void) | undefined
try {
  unlock = acquireDataLock(from)
  // Reserve an unused destination instead of replacing a previous backup.
  await mkdir(to, { mode: 0o700 })
  try {
    const db = openDatabase(from)
    try {
      db.query('VACUUM INTO ?').run(join(temp,dbName))
    } finally { db.close() }
    await cp(join(from,'media'), join(temp,'media'), { recursive: true, errorOnExist: true })
    await rename(temp,to)
  } catch (error) {
    await rm(to, { recursive: true, force: true })
    throw error
  }
  console.log('Backup saved:', to)
} finally {
  unlock?.()
  await rm(temp, { recursive: true, force: true })
}
