import type { Database } from 'bun:sqlite'
import { rmSync } from 'node:fs'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { Recording } from '../../../packages/protocol/index.ts'
import { transcribe } from './cohere.ts'
import { decode, filesAt, playback, upload } from './files.ts'
import { mediaStore } from './store.ts'
import { json, page, reject, text } from './validate.ts'

type Options = {
  db: Database; dataDir: string; maxBytes?: number; maxDurationMs?: number
  modelPath?: string; cli?: string; onDelete?: (id: string) => void
}
type Job = Pick<Recording, 'id' | 'sha256'> & { format: string }
type Status = Pick<Recording, 'status' | 'error' | 'durationMs'>

export function createMedia(options: Options) {
  const { db, dataDir, maxBytes = 128 * 1024 * 1024, maxDurationMs = 45 * 60_000, modelPath, cli = 'transcribe-cli' } = options
  const store = mediaStore(db)
  const files = filesAt(dataDir)
  const status = (id: string) => db.query<Status, [string]>('SELECT status,error,durationMs FROM recordings WHERE id=?').get(id)
  // Only the data-directory lock owner may reclaim work or sweep files after an interrupted write.
  files.recover(id => !!status(id))
  const claim = db.query<Job, []>(`UPDATE recordings SET status='processing' WHERE rowid=(
    SELECT rowid FROM recordings WHERE status='queued' ORDER BY rowid LIMIT 1
  ) RETURNING id,sha256,format`)
  let enabled = false, closed = false, active: { id: string; controller: AbortController } | undefined
  let running: Promise<void> | undefined
  async function processJob(job: Job) {
    const { id, format, sha256 } = job
    const paths = files.path(id)
    const controller = new AbortController()
    const signal = controller.signal
    active = { id, controller }
    let decoded = false
    try {
      const duration = await decode(paths, format, maxDurationMs, signal)
      if (signal.aborted) return
      db.query('UPDATE recordings SET durationMs=? WHERE id=?').run(duration, id)
      decoded = true
      if (modelPath) {
        const result = await transcribe(paths.pcm, modelPath, cli, signal)
        if (signal.aborted) return
        const exists = db.query('SELECT 1 FROM transcripts WHERE recordingId=? AND engine=? AND model=? AND version=?')
          .get(id, result.engine, result.model, result.version)
        if (!exists) store.importTranscript(id, { ...result, sha256 })
      }
      db.query("UPDATE recordings SET status='ready',error=NULL WHERE id=?").run(id)
    } catch (error) {
      if (signal.aborted) return
      const message = decoded ? '本机转录失败。可直接校对、导入逐字稿，或检查模型设置后重试。'
        : error instanceof HTTPException ? error.message : '无法解码录音，请检查文件和 FFmpeg。'
      db.query("UPDATE recordings SET status='failed',error=? WHERE id=?").run(message, id)
    } finally {
      active = undefined
      rmSync(paths.pcm, { force: true })
      rmSync(paths.staging, { force: true })
    }
  }
  function wake() {
    if (!enabled || running) return
    const job = claim.get()
    if (!job) return
    running = processJob(job).finally(() => {
      running = undefined
      wake()
    })
  }
  function start() {
    if (closed || enabled) return
    db.query("UPDATE recordings SET status='queued' WHERE status='processing'").run()
    enabled = true
    wake()
  }
  const uploads = new Set<Promise<Response>>()
  async function stop() {
    enabled = false
    closed = true
    active?.controller.abort()
    await Promise.allSettled([...uploads, running])
  }

  async function ingest(request: Request) {
    const capture = request.headers.get('X-Capture') || 'unknown'
    const task = request.headers.get('X-Task') || null
    if (!['duplex', 'headset', 'unknown'].includes(capture)) reject('采集方式无效。')
    if (task && !['narrative-60s-v1', 'explanation-60s-v1'].includes(task)) reject('请检查短答类型。')
    let name: string
    try { name = text(decodeURIComponent(request.headers.get('X-Filename') || '录音'), 255) }
    catch { reject('请检查录音文件名。') }
    const id = crypto.randomUUID()
    let saved = false
    try {
      const { sha256, format } = await upload(request, files.path(id), maxBytes)
      if (closed) reject('服务正在关闭。', 409)
      const duplicate = db.query<{ id: string }, [string]>('SELECT id FROM recordings WHERE sha256=?').get(sha256)
      if (duplicate) return Response.json(store.get(duplicate.id))
      db.query(`INSERT INTO recordings(id,name,createdAt,capture,task,sha256,format,status)
        VALUES(?,?,?,?,?,?,?,'queued')`).run(id, name, new Date().toISOString(), capture, task, sha256, format)
      saved = true
      const result = store.get(id)
      wake()
      return Response.json(result, { status: 201 })
    } finally { if (!saved) files.remove(id) }
  }

  const routes = new Hono()
  routes.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
    throw error
  })
  routes.post('/', async c => {
    if (closed || uploads.size >= 2) reject('上传任务繁忙，请稍后重试。', 429)
    const task = ingest(c.req.raw)
    uploads.add(task)
    try { return await task } finally { uploads.delete(task) }
  })
  routes.get('/', c => c.json(store.list(page(c.req.query('cursor'), c.req.query('limit')))))
  routes.get('/:id', c => c.json(store.detail(c.req.param('id'))))
  routes.get('/:id/status', c => c.json(status(c.req.param('id')) ?? reject('找不到录音。', 404)))
  routes.get('/:id/audio', c => {
    const item = store.get(c.req.param('id'))
    return playback(files.path(item.id).audio, c.req.header('Range'))
  })
  routes.get('/:id/original', c => {
    const item = store.get(c.req.param('id'))
    return new Response(Bun.file(files.path(item.id).source), { headers: {
      'Content-Type': 'application/octet-stream', 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(item.name),
    } })
  })
  routes.post('/:id/retry', c => {
    const item = store.get(c.req.param('id'))
    if (item.status !== 'failed' && !(modelPath && item.status === 'ready')) reject('当前任务不能重试。', 409)
    db.query("UPDATE recordings SET status='queued',error=NULL WHERE id=?").run(item.id)
    wake()
    return c.json({ status: 'queued' }, 202)
  })
  routes.delete('/:id', c => {
    const { id } = store.get(c.req.param('id'))
    db.transaction(() => {
      options.onDelete?.(id)
      db.query('DELETE FROM recordings WHERE id=?').run(id)
    })()
    if (active?.id === id) active.controller.abort()
    files.remove(id)
    return c.body(null, 204)
  })
  routes.get('/:id/trend', c => c.json({ items: store.trend(c.req.param('id'), c.req.query('transcriptId')) }))
  routes.post('/:id/transcripts', async c => c.json(store.importTranscript(c.req.param('id'), await json(c.req.raw, 8 * 1024 * 1024)), 201))
  routes.get('/:id/transcripts/:tid/export', c => {
    const raw = c.req.query('raw') === '1'
    const id = c.req.param('tid')
    const data = store.exportTranscript(c.req.param('id'), id, raw)
    c.header('Content-Disposition', 'attachment; filename="' + id + (raw ? '.raw.json' : '.reviewed.json') + '"')
    return c.json(data)
  })
  routes.get('/:id/transcripts/:tid/segments', c => c.json(store.segments(c.req.param('id'), c.req.param('tid'),
    c.req.query('raw') === '1', page(c.req.query('cursor'), c.req.query('limit')))))
  routes.post('/:id/transcripts/:tid/segments', async c =>
    c.json(store.edit(c.req.param('id'), c.req.param('tid'), null, await json(c.req.raw)), 201))
  routes.patch('/:id/transcripts/:tid/segments/:sid', async c =>
    c.json(store.edit(c.req.param('id'), c.req.param('tid'), c.req.param('sid'), await json(c.req.raw))))
  return { routes, start, stop, resolveSegment: store.resolveSegment }
}
