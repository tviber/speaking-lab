import { createHash } from 'node:crypto'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createStore } from '../server/store.ts'
import { createRecordingRoutes } from '../server/recordings.ts'
import type { Transcriber } from '../server/recordings-worker.ts'

// Synthetic PCM; exercises actual decoder and byte ranges without committing a voice recording.
function wav(ms = 1000) {
  const b = new Uint8Array(44 + 32 * ms)
  const view = new DataView(b.buffer)
  const tag = (i: number, text: string) => b.set(new TextEncoder().encode(text), i)
  tag(0, 'RIFF'); view.setUint32(4, b.length - 8, true); tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 16_000, true); view.setUint32(28, 32_000, true); view.setUint16(32, 2, true)
  view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, b.length - 44, true)
  return b
}
const post = { method: 'POST' }
const upload = (ms = 1000) => ({ ...post, headers: { 'Content-Type': 'audio/wav' }, body: wav(ms) })
const edit = (revision: number, spans: unknown[]) => ({
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, spans }),
})
function fixture(t: TestContext, options: Partial<Parameters<typeof createRecordingRoutes>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sl-audio-'))
  const dbPath = join(dir, 'test.sqlite')
  const store = createStore(dbPath)
  let api = createRecordingRoutes({ dbPath, ...options })
  t.after(async () => { await api.close(); store.close(); rmSync(dir, { recursive: true, force: true }) })
  return {
    dbPath, api, store, files: () => readdirSync(dbPath + '.media'),
    async restart(transcribe?: Transcriber) {
      await api.close()
      api = createRecordingRoutes({ dbPath, transcribe })
      return api
    },
  }
}

test('actual decoder, size and duration limits, invalid formats, dedup and byte ranges', async t => {
  const { api, files } = fixture(t, { maxBytes: 50_000, maxDurationMs: 1100 })
  assert.equal((await api.request('/', upload(2000))).status, 413)
  assert.equal((await api.request('/', upload(1200))).status, 413)
  assert.equal((await api.request('/', { ...upload(), body: 'not an audio file' })).status, 415)
  assert.equal((await api.request('/', { ...upload(), body: 'RIFF1111WAVEcorrupt' })).status, 415)
  assert.equal(files().length, 0)
  const saved = await api.request('/?single=1&protocol=narrative-60s-v1', upload())
  assert.equal(saved.status, 201)
  const { id } = await saved.json()
  const dup = await api.request('/', upload())
  assert.deepEqual(await dup.json(), { id, status: 'manual', duplicate: true })
  assert.equal(files().length, 2)
  const detail = await (await api.request('/' + id)).json()
  assert.equal(detail.capture, 'headset')
  assert.equal(detail.durationMs, 1000)
  const get = (range: string) => api.request('/' + id + '/audio', { headers: { Range: range } })
  const head = await get('bytes=0-3')
  assert.equal(head.status, 206)
  assert.equal(head.headers.get('content-range'), 'bytes 0-3/32044')
  assert.equal(await head.text(), 'RIFF')
  assert.equal((await (await get('bytes=-16')).arrayBuffer()).byteLength, 16)
  assert.equal((await get('bytes=60000-')).status, 416)
})

test('speaker edits, stale revisions, immutable snapshots, exact export identity and cascade', async t => {
  const { api, files, store } = fixture(t)
  const path = '/' + (await (await api.request('/', upload())).json()).id
  const span = { startMs: 0, endMs: 200, speaker: 'user', text: 'A test.' }
  const save = (revision: number, spans: unknown[]) => api.request(path + '/spans', edit(revision, spans))
  assert.equal((await save(0, [{ ...span, endMs: 1001 }])).status, 400)
  assert.equal((await save(0, [span, { ...span, speaker: 'assistant', startMs: 200, endMs: 400 },
    { ...span, speaker: 'unknown', startMs: 400, endMs: 600 },
    { ...span, overlap: true, startMs: 600, endMs: 800 }])).status, 200)
  assert.equal((await save(0, [])).status, 409)
  const snapshot = async (revision: number) => (await (await api.request(path + '/session?revision=' + revision, post)).json()).sessionId
  const a = await snapshot(1)
  assert.equal(await snapshot(1), a)
  assert.equal(store.session(a)?.transcript, 'A test.')
  const unrelated = store.add('A test.', new Date().toISOString()).session
  assert.notEqual(unrelated.id, a)
  assert.equal((await save(1, [{ ...span, text: 'Changed.' }])).status, 200)
  const b = await snapshot(2)
  assert.notEqual(b, a)
  assert.equal((await (await api.request('/session/' + a)).json()).spans[0].text, 'A test.')
  assert.equal(api.deleteSession(a), true)
  assert.equal(files().length, 2)
  assert.equal(api.deleteSession(b), true)
  assert.equal(files().length, 0)
  assert.equal((await api.request(path)).status, 404)
  assert.ok(store.session(unrelated.id))
})

const result = { version: 'test-v1', spans: [{ startMs: 0, endMs: 900, text: 'yes', words: [{ startMs: 0, endMs: 900, text: 'yes' }] }] }
async function waitFor(api: ReturnType<typeof createRecordingRoutes>, id: string, state: string) {
  for (let i = 0; i < 100 && api.status(id) !== state; i++) await delay(10)
  assert.equal(api.status(id), state)
}

test('background ASR recovers unfinished work after restart; immutable raw and no fabricated alignment', async t => {
  const { api, restart } = fixture(t, { transcribe: (_, signal) => new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })) })
  const { id } = await (await api.request('/', upload())).json()
  await waitFor(api, id, 'processing')
  const resumed = await restart(async () => result)
  await waitFor(resumed, id, 'ready')
  const path = '/' + id
  const data = await (await resumed.request(path)).json()
  assert.equal(data.raw[0].speaker, 'unknown')
  assert.equal(data.raw[0].words.length, 1)
  const change = { ...data.spans[0], speaker: 'user', text: 'no' }
  const updated = await (await resumed.request(path + '/spans', edit(data.revision, [change]))).json()
  assert.equal(updated.spans[0].words, undefined)
  assert.deepEqual(updated.raw, data.raw)
  const session = await (await resumed.request(path + '/session?revision=' + updated.revision, post)).json()
  assert.ok(session.sessionId)
  assert.equal((await resumed.request(path, { method: 'DELETE' })).status, 204)
  assert.equal((await (await resumed.request('/session/' + session.sessionId)).json()).recordingId, null)
})

test('ASR failures are retryable; deleting during processing cannot resurrect data', async t => {
  let calls = 0, cancelled = false
  const { api, files } = fixture(t, { transcribe: async (_, signal) => {
    if (++calls === 1) throw new Error('failed')
    return new Promise(resolve => signal.addEventListener('abort', () => {
      cancelled = true; resolve(result)
    }, { once: true }))
  } })
  const { id } = await (await api.request('/', upload())).json()
  await waitFor(api, id, 'failed')
  assert.equal((await api.request('/' + id + '/retry', post)).status, 202)
  await waitFor(api, id, 'processing')
  assert.equal((await api.request('/' + id, { method: 'DELETE' })).status, 204)
  assert.equal(cancelled, true)
  await delay(5)
  assert.equal(api.status(id), undefined)
  assert.equal(files().length, 0)
})

test('another service cannot reset active media work, but release permits restart', async t => {
  const { api, dbPath, restart, files } = fixture(t)
  const { id } = await (await api.request('/', upload())).json()
  assert.throws(() => createRecordingRoutes({ dbPath }), /Recording storage is busy/)
  assert.equal(files().length, 2)
  const resumed = await restart()
  assert.equal(resumed.status(id), 'manual')
  assert.equal(files().length, 2)
})

test('device verbatim imports are tied to original bytes and cannot overwrite evidence', async t => {
  const { api } = fixture(t)
  const { id } = await (await api.request('/', upload())).json()
  const file = await (await api.request('/' + id)).json()
  assert.equal(file.audioSha256, createHash('sha256').update(wav()).digest('hex'))
  const payload = { schema: 'speaking-lab.timed-transcript.v1', mode: 'verbatim',
    audioSha256: file.audioSha256, version: 'cohere-nano/android/q8/pinned', spans: result.spans }
  const load = (body: unknown) => api.request('/' + id + '/recognized', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  assert.equal((await load({ ...payload, audioSha256: 'other-file' })).status, 400)
  assert.equal((await load({ ...payload, mode: 'clean' })).status, 400)
  assert.equal((await load({ ...payload, spans: [{ startMs: 0, endMs: 1200, text: 'overshoot' }] })).status, 400)
  const editSpan = { speaker: 'user', text: 'My edit', startMs: 0, endMs: 1000 }
  assert.equal((await api.request('/' + id + '/spans', edit(0, [editSpan]))).status, 200)
  const imported = await load(payload)
  assert.equal(imported.status, 201)
  const detail = await imported.json()
  assert.equal(detail.raw[0].speaker, 'unknown')
  assert.equal(detail.raw[0].words.length, 1)
  assert.equal(detail.spans[0].text, 'My edit')
  assert.equal(detail.analysisVersion, 'edge:verbatim-v1:cohere-nano/android/q8/pinned')
  assert.equal((await load(payload)).status, 409)
})
