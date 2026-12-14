import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer as httpServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { isIP } from 'node:net'
import { MAX_RECORDING_BYTES } from './recordings-media.ts'
import { uploadPage } from './upload-page.ts'

type Recorder = {
  ingest(request: Request): Promise<{ id: string; duplicate: boolean; status: string }>
  status(id: string): string | undefined
}

const loopback = (host: string) => host === '127.0.0.1' || host === '::1'
const messages = new Map([
  [400, '录音为空、损坏或不能读取。'], [401, '请检查上传密钥。'], [403, '请使用本站上传页。'],
  [404, '没有找到这项任务。'], [413, '录音超过大小或时长限制。'], [415, '请上传支持的音频文件。'],
  [429, '当前上传较多，稍后再试。'], [503, '录音服务暂不可用，请稍后重试。'],
])
function matches(actual: string | undefined, expected: string) {
  const given = Buffer.from(actual ?? '')
  const wanted = Buffer.from(expected)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

// Do not re-expose the local app or forward arbitrary client headers to the recording worker.
export function createUploadServer(recorder: Recorder, token: string, options: {
  tls?: { cert: Buffer; key: Buffer }; maxBytes?: number
} = {}) {
  if (token === 'generate_a_random_base64url_token_first' || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new Error('Set UPLOAD_TOKEN to a random 32–256 character base64url secret.')
  const maxBytes = options.maxBytes ?? MAX_RECORDING_BYTES
  // A phone knows the bearer; only this process may mint receipts for accepted uploads.
  const signingKey = randomBytes(32)
  const receipt = (id: string) => createHmac('sha256', signingKey).update('speaking-lab:job:' + id).digest('base64url')
  let active = 0
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const json = (code: number, body: object) => {
      if (code >= 400) res.setHeader('Connection', 'close')
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    const fail = (code: number) => json(code, { error: messages.get(code) })
    const host = req.headers.host
    if (!host || !/^([\w.-]+|\[[\da-f:]+\])(:\d+)?$/i.test(host)) return fail(400)
    const origin = req.headers.origin
    const local = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)
    if (origin && origin !== 'https://' + host && (options.tls || !local || origin !== 'http://' + host)) return fail(403)
    if (req.method === 'GET' && req.url === '/') {
      const nonce = randomBytes(18).toString('base64')
      res.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'self'; script-src 'nonce-" + nonce +
        "'; style-src 'nonce-" + nonce + "'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(uploadPage(nonce, maxBytes))
      return
    }
    if (!matches(req.headers.authorization, 'Bearer ' + token)) return fail(401)
    const job = req.url?.match(/^\/api\/jobs\/([\w-]{1,128})$/)
    if (req.method === 'GET' && job) {
      const proof = req.headers['x-upload-receipt']
      if (typeof proof !== 'string' || !matches(proof, receipt(job[1]))) return fail(404)
      const status = recorder.status(job[1])
      return status ? json(200, { status }) : fail(404)
    }
    if (req.method !== 'POST' || req.url !== '/api/recordings') return fail(404)
    const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? ''
    if (!/^(audio\/[a-z0-9.+-]+|application\/octet-stream)$/.test(type) || req.headers['content-encoding']) return fail(415)
    if (Number(req.headers['content-length']) > maxBytes) return fail(413)
    if (req.headers['content-length'] === '0') return fail(400)
    if (active >= 2) return fail(429)
    const url = new URL('http://localhost/api/recordings')
    if (req.headers['x-single-speaker'] === '1') url.searchParams.set('single', '1')
    const protocol = req.headers['x-protocol']
    if (protocol) {
      if (protocol !== 'narrative-60s-v1' && protocol !== 'explanation-60s-v1') return fail(400)
      url.searchParams.set('protocol', protocol)
    }
    if (req.headers.expect) res.writeContinue()
    const controller = new AbortController()
    const onClose = () => controller.abort()
    res.once('close', onClose)
    let total = 0
    const chunks = req.iterator({ destroyOnReturn: false })
    const body = new ReadableStream<Uint8Array>({
      async pull(stream) {
        const chunk = await chunks.next()
        if (chunk.done) {
          res.setTimeout(100_000) // Allow the bounded FFmpeg conversion after the last audio byte.
          return stream.close()
        }
        total += chunk.value.length
        if (total > maxBytes) return stream.error(new Error('Upload too large'))
        stream.enqueue(chunk.value)
      },
    })
    active++
    try {
      const request = new Request(url, {
        method: 'POST', headers: { 'Content-Type': type }, body, duplex: 'half', signal: controller.signal,
      } as RequestInit)
      const { id, duplicate, status } = await recorder.ingest(request)
      if (total > maxBytes) return fail(413)
      json(duplicate ? 200 : 202, { id, status, duplicate, receipt: receipt(id) })
    } catch (error) {
      const code = (error as { status?: number })?.status
      fail(total > maxBytes ? 413 : code && messages.has(code) ? code : 503)
    } finally {
      active--
      res.off('close', onClose)
      await chunks.return?.(undefined)
    }
  }
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(503, { Connection: 'close' })
      res.end()
    })
  }
  const server = options.tls ? httpsServer(options.tls, handler) : httpServer(handler)
  server.on('checkContinue', handler)
  server.requestTimeout = 180_000
  server.headersTimeout = 15_000
  server.setTimeout(30_000)
  server.maxConnections = 24
  return server
}

export function startUploadServer(recorder: Recorder, env: NodeJS.ProcessEnv = process.env) {
  if (!env.UPLOAD_PORT) return
  const host = env.UPLOAD_HOST || '127.0.0.1'
  const port = Number(env.UPLOAD_PORT)
  if (!isIP(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid UPLOAD_HOST IP or UPLOAD_PORT.')
  const { UPLOAD_TLS_CERT: cert, UPLOAD_TLS_KEY: key } = env
  if ((!loopback(host) || cert || key) && !(cert && key)) {
    throw new Error('Non-loopback uploads require both UPLOAD_TLS_CERT and UPLOAD_TLS_KEY.')
  }
  const tls = cert && key ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined
  const server = createUploadServer(recorder, env.UPLOAD_TOKEN ?? '', { tls })
  return server.listen(port, host, () => {
    console.log('Speaking Lab uploader: %s://%s:%d', tls ? 'https' : 'http', host.includes(':') ? '[' + host + ']' : host, port)
  })
}
