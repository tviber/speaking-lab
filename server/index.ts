import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { createApp } from './app.ts'
import { createStore } from './store.ts'
import { localCohere } from './cohere-asr.ts'
import { createRecordingRoutes } from './recordings.ts'
import { startUploadServer } from './upload.ts'
import { openAI } from './openai.ts'
import { openAITraining } from './training-candidates.ts'

const dbPath = resolve(process.env.SPEAKING_DB_PATH || '.data/speaking-lab.sqlite')
const port = Number(process.env.PORT || 3000)
const delayHours = Number(process.env.RETEST_DELAY_HOURS ?? '72')
if (!Number.isFinite(delayHours) || delayHours < 0 || delayHours > 720) {
  throw new Error('RETEST_DELAY_HOURS must be between 0 and 720.')
}
if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Invalid PORT.')
mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 })
const store = createStore(dbPath)
const key = process.env.OPENAI_API_KEY?.trim()
const model = process.env.OPENAI_MODEL?.trim()
const cohereModel = process.env.SPEAKING_COHERE_GGUF?.trim()
const recordings = createRecordingRoutes({
  dbPath, transcribe: cohereModel ? localCohere(cohereModel, process.env.SPEAKING_TRANSCRIBE_CLI?.trim() || undefined) : undefined,
})
const uploadServer = startUploadServer(recordings)
const api = createApp({
  store, delayHours, recordings, deleteSession: (id) => recordings.deleteSession(id),
  assessor: key && model ? openAI(key, model) : undefined,
  trainingAssessor: key && model ? openAITraining(key, model) : undefined,
})
const app = new Hono()
app.use('*', async (c, next) => {
  const host = c.req.header('Host') ?? ''
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i.test(host)) {
    return c.text('Only loopback requests are accepted.', 403)
  }
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('Content-Security-Policy', "default-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  await next()
})
app.route('/', api)
if (existsSync('dist/index.html')) {
  app.get('*', serveStatic({ root: './dist' }))
} else {
  app.get('/', (c) => c.text('Run npm run dev for Vite or npm run build before npm start.'))
}
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, () => {
  console.log(`Speaking Lab: http://127.0.0.1:${port} (${key && model ? 'optional AI enabled' : 'manual mode'})`)
})
let stopping = false
const stop = async () => {
  if (stopping) return
  stopping = true
  async function close(listener: typeof server | typeof uploadServer) {
    if (!listener) return
    await new Promise<void>(resolve => {
      listener.close(() => resolve())
      if ('closeIdleConnections' in listener) listener.closeIdleConnections()
    })
  }
  await Promise.all([close(server), close(uploadServer)])
  await recordings.close()
  store.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
