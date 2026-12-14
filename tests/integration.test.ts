import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { createApp } from '../server/app.ts'
import { createStore } from '../server/store.ts'

test('raw local audio bypasses the JSON cap but not the site guard', async () => {
  const store = createStore(':memory:')
  const recordings = new Hono()
  let calls = 0
  recordings.post('/', async c => {
    calls++
    return c.json({ bytes: (await c.req.arrayBuffer()).byteLength }, 201)
  })
  try {
    const app = createApp({ store, recordings })
    const raw = {
      method: 'POST', body: new Uint8Array(80_000),
      headers: { 'Content-Type': 'audio/wav', Origin: 'http://localhost:5173' },
    }
    assert.equal((await app.request('/api/recordings', {
      ...raw, headers: { ...raw.headers, Origin: 'https://not-local.example' },
    })).status, 403)
    assert.equal((await app.request('/api/recordings', {
      ...raw, headers: { ...raw.headers, 'Sec-Fetch-Site': 'cross-site' },
    })).status, 403)
    assert.equal(calls, 0)
    const upload = await app.request('/api/recordings', raw)
    assert.equal(upload.status, 201)
    assert.equal(upload.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(await upload.json(), { bytes: 80_000 })
    assert.equal(calls, 1)
    const legacy = await app.request('/api/sessions', raw)
    assert.equal(legacy.status, 415)
  } finally { store.close() }
})
