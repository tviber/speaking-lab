import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { resolve } from 'node:path'
import { createAccess } from './auth.ts'
import { acquireDataLock, openDatabase } from './storage.ts'
import { createMedia } from './media/index.ts'
import { createTraining, deleteRecordingEvidence } from './training/index.ts'
import { createProviders, type Credentials } from './providers.ts'
import { liveRoute, type Connect } from './live.ts'

type Options = {
  keys?: Credentials; connect?: Connect; catalog?: Parameters<typeof createProviders>[2]
  dataDir: string; clock?: () => Date; delayHours?: number; password?: string; publicOrigin?: string;
  loopbackDevOrigin?: string; distDir?: string; assessor?: (text: string) => Promise<unknown>
  media?: Omit<Parameters<typeof createMedia>[0], 'db' | 'dataDir' | 'onDelete'>
}
export function createApp(options: Options) {
  const { dataDir, publicOrigin, delayHours = 72, clock, assessor } = options
  if (!Number.isFinite(delayHours) || delayHours < 0 || delayHours > 720) throw new Error('Invalid retest delay.')
  const access = createAccess(options)
  const unlock = acquireDataLock(dataDir)
  try {
    const db = openDatabase(dataDir)
    try {
      const {routes, start, stop, resolveSegment} = createMedia({
        ...options.media, db, dataDir, onDelete: id => deleteRecordingEvidence(db,id)
      })
      const providers = createProviders(db, options.keys, options.catalog)
      const training = createTraining({db, clock, delayHours, assessor, resolveSegment, coaching: providers.coaching})
      const app = new Hono()
      app.use('*', async (c, next) => {
        c.header('Cache-Control', 'no-store')
        c.header('X-Content-Type-Options', 'nosniff')
        c.header('Referrer-Policy', 'no-referrer')
        c.header('Cross-Origin-Resource-Policy', 'same-origin')
        c.header('X-Frame-Options', 'DENY')
        if (publicOrigin) c.header('Strict-Transport-Security', 'max-age=31536000')
        const denied = access.validate(c)
        if (denied) return denied
        await next()
      })
      app.onError((error, c) => {
        if (error instanceof SyntaxError) return c.json({ error: '请输入有效的 JSON。' }, 400)
        console.error('Request failed', error.name)
        return c.json({ error: '服务暂时无法处理请求。' }, 500)
      })
      app.get('/healthz', c => c.text('ok'))
      app.get('/api/config', c => c.json({
        authenticated: access.authenticated(c), authRequired: access.required, delayHours, aiAvailable: !!assessor
      }))
      const rejectLarge = (c: Parameters<typeof access.login>[0]) => c.json({ error: '请求过大。' }, 413)
      app.post('/api/login', bodyLimit({ maxSize: 4096, onError: rejectLarge }), access.login)
      app.use('/api/*', async (c,next) => {
        if (!access.authenticated(c)) return c.json({error:'请先登录。'},401)
        await next()
      })
      app.post('/api/logout', access.logout)
      app.route('/api/providers', providers.routes)
      app.get('/api/live', liveRoute(providers.voice,access.authenticated,publicOrigin ?? options.loopbackDevOrigin,options.connect))
      app.route('/api/training', training)
      app.route('/api/recordings', routes)
      app.all('/api/*', c => c.json({error:'找不到接口。'},404))
      const dist = resolve(options.distDir ?? 'dist')
      app.on(['GET','HEAD'], '/', c => {
        const index = Bun.file(resolve(dist,'index.html'))
        return index.exists().then(exists => exists ? new Response(c.req.method === 'HEAD' ? null : index, { headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        }}) : c.text('Run bun run build to generate the web app.', 404))
      })
      // Never serve project source, database files, or user-controlled filesystem paths.
      app.on(['GET','HEAD'], '/assets/:name', async c => {
        const name = c.req.param('name')
        if (!/^[A-Za-z0-9_-]+\.(?:js|css|woff2|svg)$/.test(name)) return c.notFound()
        const file = Bun.file(resolve(dist,'assets',name))
        if (!await file.exists()) return c.notFound()
        c.header('Cache-Control', 'public, max-age=31536000, immutable')
        return new Response(c.req.method === 'HEAD' ? null : file, { headers: { 'Content-Type': file.type } })
      })
      let stopping: Promise<void> | undefined
      return {
        app, start, stop() {
          return stopping ??= (async () => {
            try { await stop() } finally { try { db.close() } finally { unlock() } }
          })()
        }
      }
    } catch (error) {
      db.close()
      throw error
    }
  } catch (error) {
    unlock()
    throw error
  }
}
