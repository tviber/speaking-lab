import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as secureRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRecordingRoutes } from '../server/recordings.ts'
import { createStore } from '../server/store.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
import test from 'node:test'
import { createUploadServer, startUploadServer } from '../server/upload.ts'

const token = randomBytes(32).toString('base64url')
const auth = { authorization: 'Bearer ' + token }

function fake() {
  const uploaded: { url: URL; headers: Headers; body: string }[] = []
  const checked: string[] = []
  const recorder = {
    async ingest(req: Request) {
      const body = await req.text()
      if (body === 'bad') throw Object.assign(new Error('private details'), { status: 415 })
      const duplicate = uploaded.some(previous => previous.body === body)
      uploaded.push({ url: new URL(req.url), headers: req.headers, body })
      return { id: 'phone-1', status: 'queued', duplicate, hidden: 'private details' }
    },
    status(id: string) {
      checked.push(id)
      return id === 'phone-1' ? 'ready' : undefined
    },
  }
  return { recorder, uploaded, checked }
}

async function listen(t: import('node:test').TestContext) {
  const state = fake()
  const server = createUploadServer(state.recorder, token, { maxBytes: 8 })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections() }))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return { ...state, root: 'http://127.0.0.1:' + address.port }
}

test('uploader is disabled by default and refuses insecure network binds or weak credentials', () => {
  const { recorder } = fake()
  assert.equal(startUploadServer(recorder, {}), undefined)
  assert.throws(() => startUploadServer(recorder, { UPLOAD_PORT: '3001', UPLOAD_TOKEN: 'weak' }), /UPLOAD_TOKEN/)
  assert.throws(() => startUploadServer(recorder, {
    UPLOAD_PORT: '3001', UPLOAD_TOKEN: token, UPLOAD_HOST: '0.0.0.0',
  }), /TLS/)
  assert.throws(() => startUploadServer(recorder, {
    UPLOAD_PORT: '3001', UPLOAD_TOKEN: token, UPLOAD_HOST: 'localhost.example',
  }), /UPLOAD_HOST/)
})

test('phone page has no bearer, prevents cross-origin writes, refuses library requests and unauthenticated uploads', async t => {
  const { root, uploaded } = await listen(t)
  const page = await fetch(root + '/')
  assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  const markup = await page.text()
  assert.match(markup, /type="file"/)
  assert.doesNotMatch(markup, /localStorage|sessionStorage/)
  assert.ok(!markup.includes(token))
  assert.equal((await fetch(root + '/api/sessions', { headers: auth })).status, 404)
  assert.equal((await fetch(root + '/api/recordings', { headers: auth })).status, 404)
  const url = root + '/api/recordings'
  const body = { method: 'POST', body: 'abcd' }
  const denied = await fetch(url, { ...body, headers: { ...auth, origin: 'https://another.example' } })
  assert.equal(denied.status, 403)
  assert.equal(denied.headers.get('access-control-allow-origin'), null)
  assert.equal((await fetch(url, body)).status, 401)
  assert.equal((await fetch(url, { ...body, headers: { authorization: 'Bearer ' + 'x'.repeat(token.length) } })).status, 401)
  assert.equal((await fetch(url, { ...body, headers: auth })).status, 415)
  assert.equal(uploaded.length, 0)
})

test('upload forwards only explicit capture flags, returns a scoped receipt and handles exact retries', async t => {
  const { root, uploaded, checked } = await listen(t)
  const post = (body: string) => fetch(root + '/api/recordings', {
    method: 'POST', body, headers: {
      ...auth, 'Content-Type': 'audio/mp4', 'X-Single-Speaker': '1', 'X-Protocol': 'narrative-60s-v1', origin: root,
    },
  })
  const first = await post('abcd')
  assert.equal(first.status, 202)
  assert.equal(uploaded[0].body, 'abcd')
  assert.deepEqual([...uploaded[0].headers], [['content-type', 'audio/mp4']])
  assert.equal(uploaded[0].url.searchParams.get('single'), '1')
  assert.equal(uploaded[0].url.searchParams.get('protocol'), 'narrative-60s-v1')
  const received = await first.json() as { receipt: string; id: string }
  assert.deepEqual(Object.keys(received).sort(), ['duplicate', 'id', 'receipt', 'status'])
  assert.equal((await post('abcd')).status, 200)
  const url = root + '/api/jobs/' + received.id
  const headers = { ...auth, 'X-Upload-Receipt': received.receipt }
  assert.equal((await fetch(url)).status, 401)
  assert.equal((await fetch(url, { headers: auth })).status, 404)
  assert.equal((await fetch(root + '/api/jobs/other', { headers })).status, 404)
  assert.deepEqual(checked, [])
  assert.deepEqual(await (await fetch(url, { headers })).json(), { status: 'ready' })
  assert.deepEqual(checked, ['phone-1'])
  const bad = await post('bad')
  assert.equal(bad.status, 415)
  assert.doesNotMatch(await bad.text(), /private details/)
})

test('fixed and chunked body caps are enforced independently of worker and before retaining bytes', async t => {
  const { root, uploaded } = await listen(t)
  const url = root + '/api/recordings'
  const headers = { ...auth, 'Content-Type': 'audio/wav' }
  assert.equal((await fetch(url, { method: 'POST', headers, body: '123456789' })).status, 413)
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(url, { method: 'POST', headers }, response => {
      response.resume()
      resolve(response.statusCode)
    })
    req.on('error', reject)
    req.write('123456')
    req.end('789')
  })
  assert.equal(status, 413)
  assert.equal(uploaded.length, 0)
})

test('HTTPS phone upload is visible in the local recording store, and deletion invalidates the receipt', async t => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0 || spawnSync('openssl', ['version']).status !== 0) {
    return t.skip('Requires FFmpeg and OpenSSL')
  }
  const dir = mkdtempSync(join(tmpdir(), 'speaking-https-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'db.sqlite')
  const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem')
  const generated = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1',
    '-days', '1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert,
  ])
  if (generated.status !== 0) return t.skip('OpenSSL lacks -addext')
  const store = createStore(dbPath)
  const recordings = createRecordingRoutes({ dbPath })
  const ca = readFileSync(cert)
  const server = createUploadServer(recordings, token, { tls: { cert: ca, key: readFileSync(key) } })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections() })
    await recordings.close()
    store.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = 'https://127.0.0.1:' + address.port
  function send(path: string, bytes?: Buffer, receipt?: string) {
    return new Promise<{ code?: number; data: { id: string; receipt: string; status: string } }>((resolve, reject) => {
      const req = secureRequest(origin + path, {
        ca, method: bytes ? 'POST' : 'GET', headers: { ...auth, origin, 'Content-Type': 'audio/wav',
          ...(receipt ? { 'X-Upload-Receipt': receipt } : {}) },
      }, res => {
        let body = ''
        res.setEncoding('utf8').on('data', s => { body += s })
        res.on('end', () => { resolve({ code: res.statusCode, data: JSON.parse(body) }) })
      })
      req.on('error', reject)
      req.end(bytes)
    })
  }
  const wav = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=d=0.5', '-f', 'wav', join(dir, 'tone.wav')])
  assert.equal(wav.status, 0)
  const { code, data } = await send('/api/recordings', readFileSync(join(dir, 'tone.wav')))
  assert.equal(code, 202)
  assert.equal(data.status, 'manual')
  assert.equal((await recordings.request('/' + data.id)).status, 200)
  const path = '/api/jobs/' + data.id
  assert.equal((await send(path, undefined, data.receipt)).code, 200)
  assert.equal((await recordings.request('/' + data.id, { method: 'DELETE' })).status, 204)
  assert.equal((await send(path, undefined, data.receipt)).code, 404)
})
