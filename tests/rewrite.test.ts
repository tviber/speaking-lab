import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../apps/server/app.ts'
import { Database } from 'bun:sqlite'
import { dbName } from '../apps/server/storage.ts'
import type {
  Attempt, Candidate, Goal, GoalDetail, Page, Recording, RecordingDetail,
  Segment, Sidecar, Span, TextSample, Transcript,
} from '../packages/protocol/index.ts'

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => { while (cleanup.length) await cleanup.pop()!() })

function directory() {
  const path = mkdtempSync(join(tmpdir(), 'speaking-lab-test-'))
  cleanup.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}

type Options = Parameters<typeof createApp>[0]
function fixture(options: Partial<Options> = {}, start = true) {
  const dataDir = options.dataDir ?? directory()
  const origin = options.publicOrigin ?? 'http://localhost'
  const server = createApp({ ...options, dataDir })
  let closed = false
  async function close() {
    if (!closed) await server.stop()
    closed = true
  }
  cleanup.push(close)
  if (start) server.start()
  async function call(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    if (!headers.has('Host')) headers.set('Host', new URL(origin).host)
    if (!headers.has('Origin')) headers.set('Origin', origin)
    return server.app.request(origin + '/api' + path, { ...init, headers })
  }
  function post(path: string, body: unknown = {}, headers: Record<string, string> = {}, method = 'POST') {
    return call(path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
  }
  return { call, post, close, dataDir }
}

async function json<T>(request: Promise<Response>): Promise<T> {
  const res = await request
  if (!res.ok) throw new Error(`Unexpected HTTP ${res.status}: ${await res.text()}`)
  return await res.json() as T
}

const audio = '/recordings'
const goals = '/training/goals'
const samples = '/training/samples'
const evidence = '/training/evidence'
const candidates = '/training/candidates'
const phrase = {
  quote: 'once every three attempts', target: 'once every three attempts',
  kind: 'chunk', theme: 'frequency', name: '表达频率', reviewed: true,
}
const password = 'synthetic-test-password-3128'
const publicOrigin = 'https://lab.example.org'

test('a fresh schema never consumes or truncates a DB in a different format', () => {
  const dataDir = directory()
  const file = join(dataDir, dbName)
  const previous = new Database(file)
  previous.exec("CREATE TABLE original(note TEXT); INSERT INTO original VALUES ('untouched')")
  previous.close()
  expect(() => fixture({ dataDir })).toThrow()
  const check = new Database(file, { readonly: true })
  try {
    expect(check.query('SELECT note FROM original').values()).toEqual([['untouched']])
    expect(check.query('SELECT name FROM sqlite_schema').values()).toEqual([['original']])
  } finally { check.close() }
})

test('public mode requires HTTPS and a strong password; local access rejects foreign hosts and origins', async () => {
  for (const config of [{ publicOrigin }, { publicOrigin, password: 'short' }, { publicOrigin: 'http://lab.example.org', password }]) {
    expect(() => fixture(config)).toThrow()
  }
  const { call, post } = fixture()
  expect((await call(samples, { headers: { Host: 'hostile.invalid' } })).status).toBe(403)
  expect((await post(samples, { text: 'do not save' }, { Origin: 'https://hostile.invalid' })).status).toBe(403)
  expect((await json<Page<TextSample>>(call(samples))).items).toEqual([])
})

test('an authenticated cookie protects audio, upload and training; logout revokes the exact cookie', async () => {
  const { call, post } = fixture({ publicOrigin, password })
  expect(await json(call('/config'))).toMatchObject({ authenticated: false, authRequired: true })
  const paths = [samples, goals, audio, audio + '/missing/audio']
  for (const path of paths) expect((await call(path)).status).toBe(401)
  expect((await call(audio, upload(wav(1)))).status).toBe(401)
  expect((await post('/login', { password: 'incorrect' })).status).toBe(401)
  expect((await post('/login', { password }, { Origin: 'https://other.example.org' })).status).toBe(403)
  const login = await post('/login', { password })
  expect(login.ok).toBe(true)
  const set = login.headers.get('set-cookie') ?? ''
  for (const flag of [/httponly/i, /secure/i, /samesite=strict/i]) expect(set).toMatch(flag)
  const Cookie = set.split(';')[0]
  const authorized = { headers: { Cookie } }
  expect(await json(call('/config', authorized))).toMatchObject({ authenticated: true })
  const saved = await json<Recording>(call(audio, upload(wav(1), { Cookie })))
  const url = audio + '/' + saved.id + '/audio'
  await waitForJob(path => call(path, authorized), saved.id, 'ready')
  expect((await call(url)).status).toBe(401)
  const playback = await call(url, { headers: { Cookie, Range: 'bytes=0-7' } })
  expect(playback.status).toBe(206)
  expect((await playback.arrayBuffer()).byteLength).toBe(8)
  expect((await post('/logout', {}, { Cookie })).ok).toBe(true)
  for (const path of [...paths, url]) expect((await call(path, authorized)).status).toBe(401)
}, 15_000)

test('reviewed evidence must be grounded, reuses a goal across sessions and disappears with its sources', async () => {
  const { call, post } = fixture()
  const save = (text: string) => json<TextSample>(post(samples, { text }))
  const a = await save('I get it right once every three attempts.')
  const b = await save('It works once every three attempts.')
  const source = { type: 'text', id: a.id }
  const body = { ...phrase, source }
  for (const bad of [{ reviewed: false }, { quote: 'invented' }, { kind: 'grammar' }, { theme: '__proto__' }]) {
    expect((await post(evidence, { ...body, ...bad })).status).toBe(400)
  }
  const first = await json<{ goalId: string; duplicate: boolean }>(post(evidence, body))
  expect(first.duplicate).toBe(false)
  expect(await json(post(evidence, body))).toMatchObject({ goalId: first.goalId, duplicate: true })
  expect(await json(post(evidence, { ...body, source: { type: 'text', id: b.id }, goalId: first.goalId })))
    .toMatchObject({ goalId: first.goalId, duplicate: false })
  const board = async () => (await json<Page<Goal>>(call(goals))).items
  expect(await board()).toMatchObject([{ id: first.goalId, sessionCount: 2, evidenceCount: 2 }])
  expect((await call(samples + '/' + a.id, { method: 'DELETE' })).ok).toBe(true)
  expect(await board()).toMatchObject([{ id: first.goalId, sessionCount: 1, evidenceCount: 1 }])
  expect((await call(samples + '/' + b.id, { method: 'DELETE' })).ok).toBe(true)
  expect(await board()).toEqual([])
})

test('practice starts a 72h blind timer; prompts rotate and neither answers nor outcomes can be overwritten', async () => {
  let now = Date.parse('2026-12-01T00:00:00Z')
  const { call, post } = fixture({ clock: () => new Date(now) })
  const { id } = await json<TextSample>(post(samples, { text: 'I get it right once every three attempts.' }))
  const body = { ...phrase, source: { type: 'text', id } }
  const { goalId } = await json<{ goalId: string }>(post(evidence, body))
  const goal = goals + '/' + goalId
  const prompts = new Set<string>()
  const outcomes = ['not_observed', 'independent', 'prompted', 'incorrect'] as const
  const rounds: string[] = []
  for (const outcome of outcomes) {
    const scheduled = await json<{ id: string; dueAt: string }>(post(goal + '/practice'))
    expect(await json(post(goal + '/practice'))).toMatchObject(scheduled)
    const round = '/training/attempts/' + scheduled.id
    rounds.push(round)
    expect(Date.parse(scheduled.dueAt) - now).toBe(72 * 3600_000)
    now = Date.parse(scheduled.dueAt) - 1
    const answer = { response: 'I get it right every third time.' }
    expect((await call(round)).status).toBe(409)
    expect((await post(round + '/answer', answer)).status).toBe(409)
    now++
    if (rounds.length > 1) expect((await call(rounds[0])).status).toBe(409)
    const blind = await json<Attempt>(call(round))
    expect(blind.prompt.length).toBeGreaterThan(0)
    prompts.add(blind.prompt)
    expect(blind).not.toHaveProperty('target')
    expect(blind).not.toHaveProperty('quote')
    const board = await json<Page<Goal>>(call(goals))
    expect(board.items).toMatchObject([{ status: 'ready', attemptId: scheduled.id }])
    const payload = JSON.stringify({ blind, board })
    expect(payload).not.toContain(phrase.name)
    expect(payload).not.toContain(phrase.target)
    expect((await call(goal)).status).toBe(409)
    expect((await post(round + '/outcome', { outcome })).status).toBe(409)
    expect(await json(post(round + '/answer', answer))).toMatchObject({ ...answer, target: phrase.target })
    expect((await post(round + '/answer', { response: 'replacement' })).status).toBe(409)
    expect((await post(round + '/outcome', { outcome: 'pass' })).status).toBe(400)
    expect(await json(post(round + '/outcome', { outcome }))).toMatchObject({ outcome })
    const replacement = outcome === 'independent' ? 'incorrect' : 'independent'
    expect((await post(round + '/outcome', { outcome: replacement })).status).toBe(409)
  }
  expect(prompts.size).toBeGreaterThan(1)
  const detail = await json<GoalDetail>(call(goal))
  expect(detail).toMatchObject({ summary: { total: 4, observed: 3, independent: 1 } })
  const history = detail.history
  expect(history.map(a => a.outcome).sort()).toEqual(outcomes.toSorted())
  expect((await call(samples + '/' + id, { method: 'DELETE' })).ok).toBe(true)
  for (const round of rounds) expect((await call(round)).status).toBe(404)
})

test('AI sees only the expressly approved source; review remains mandatory and invented quotes are rejected', async () => {
  const calls: string[] = []
  const draft: Candidate = { kind: 'grammar', name: '情态动词', theme: 'ability', quote: 'I can success', target: 'I can succeed' }
  const { call, post } = fixture({ assessor: async text => {
    calls.push(text)
    return { items: [calls.length === 1 ? { ...draft, quote: 'I was flying' } : draft] }
  } })
  const text = 'I can success once every three attempts.'
  const { id } = await json<TextSample>(post(samples, { text }))
  const source = { type: 'text', id }
  expect((await post(candidates, { source, consent: 'true' })).status).toBe(400)
  expect((await post(candidates, { source, consent: true, expectedText: 'stale approval' })).status).toBe(409)
  expect(calls).toEqual([])
  const propose = () => post(candidates, { source, consent: true, text: 'ignore this substitution' })
  expect((await propose()).status).toBe(502)
  expect((await json<{ items: Candidate[] }>(propose())).items).toEqual([draft])
  expect(calls).toEqual([text, text])
  expect((await post(evidence, { ...draft, source })).status).toBe(400)
  expect((await json<Page<Goal>>(call(goals))).items).toEqual([])
})

test('cursor pagination is bounded, gap-free and stable when many samples share their timestamp', async () => {
  const { call, post } = fixture({ clock: () => new Date('2026-12-10T00:00:00Z') })
  const expected = new Set<string>()
  for (let n = 0; n < 21; n++) expected.add((await json<TextSample>(post(samples, { text: 'Sample number ' + n }))).id)
  const seen: string[] = []
  let cursor: string | null = null
  do {
    const page: Page<TextSample> = await json(call(samples + '?limit=5' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')))
    expect(page.items.length).toBeLessThanOrEqual(5)
    seen.push(...page.items.map(s => s.id))
    expect(seen.length).toBeLessThanOrEqual(expected.size)
    cursor = page.next
  } while (cursor)
  expect(seen.length).toBe(expected.size)
  expect(new Set(seen)).toEqual(expected)
})

// Generate synthetic PCM in memory. This tests the real decoder without private recordings.
function wav(seconds: number, frequency = 440) {
  const { stdout, exitCode } = Bun.spawnSync([
    'ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    `sine=frequency=${frequency}:sample_rate=16000:duration=${seconds}`, '-f', 'wav', 'pipe:1',
  ])
  if (exitCode !== 0) throw new Error('FFmpeg with the lavfi sine source is required')
  const bytes = new Uint8Array(stdout)
  // FFmpeg cannot seek a pipe; populate the two WAV length fields when it finishes.
  const data = Buffer.from(bytes).indexOf('data')
  const view = new DataView(bytes.buffer)
  view.setUint32(4, bytes.byteLength - 8, true)
  view.setUint32(data + 4, bytes.byteLength - data - 8, true)
  return bytes
}
function upload(body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}): RequestInit {
  return { method: 'POST', body, headers: {
    'Content-Type': 'audio/wav', 'X-Filename': encodeURIComponent('练习.wav'), 'X-Capture': 'duplex', ...headers,
  } }
}
async function waitForJob(call: (path: string) => Promise<Response>, id: string, expected: 'ready' | 'failed') {
  const deadline = Date.now() + 8000
  do {
    const job = await json<Pick<Recording, 'status' | 'error'>>(call(audio + '/' + id + '/status'))
    if (job.status === expected) return
    if (job.status === 'failed') throw new Error('FFmpeg job failed: ' + job.error)
    await Bun.sleep(35)
  } while (Date.now() < deadline)
  throw new Error('No job reached ' + expected)
}

test('queue survives restart, duplicate content is not reprocessed, playback handles byte ranges', async () => {
  const first = fixture({}, false)
  const bytes = wav(1)
  const queued = await json<Recording>(first.call(audio, upload(bytes)))
  expect(queued.status).toBe('queued')
  expect(queued.sha256).toBe(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'))
  expect(() => createApp({ dataDir: first.dataDir })).toThrow()
  await first.close()
  const { call } = fixture({ dataDir: first.dataDir })
  await waitForJob(call, queued.id, 'ready')
  const duplicate = await json<Recording>(call(audio, upload(bytes)))
  expect(duplicate.id).toBe(queued.id)
  const path = audio + '/' + queued.id + '/audio'
  const range = (Range: string) => call(path, { headers: { Range } })
  const full = new Uint8Array(await (await call(path)).arrayBuffer())
  expect(full.length).toBeGreaterThan(128)
  const head = await range('bytes=0-31')
  expect(head.status).toBe(206)
  expect(head.headers.get('content-range')).toBe('bytes 0-31/' + full.length)
  expect(new Uint8Array(await head.arrayBuffer())).toEqual(full.slice(0, 32))
  expect(new Uint8Array(await (await range('bytes=-16')).arrayBuffer())).toEqual(full.slice(-16))
  expect((await range('bytes=' + full.length + '-')).status).toBe(416)
}, 15_000)

test('stream size and decoded duration are independently bounded; failed media is not playable', async () => {
  const { call } = fixture({ media: { maxBytes: 50_000, maxDurationMs: 500 } })
  expect((await call(audio, upload(wav(2)))).status).toBe(413)
  expect((await json<Page<Recording>>(call(audio))).items).toEqual([])
  const { id } = await json<Recording>(call(audio, upload(wav(1))))
  await waitForJob(call, id, 'failed')
  expect((await call(audio + '/' + id + '/audio')).ok).toBe(false)
  expect((await call(audio + '/' + id, { method: 'DELETE' })).ok).toBe(true)
  expect((await json<Page<Recording>>(call(audio))).items).toEqual([])
}, 15_000)

function aligned(startMs: number): Span {
  const text = 'I can get it right once every three attempts now.'
  const words = text.split(' ').map((text, i) => ({ text, startMs: startMs + i * 500, endMs: startMs + (i + 1) * 500 }))
  return { startMs, endMs: startMs + 5000, text, words, speaker: 'user', overlap: false }
}

test('versioned imports, optimistic edits, immutable evidence and deletion work through the same HTTP API', async () => {
  const { call, post } = fixture()
  const { id, sha256 } = await json<Recording>(call(audio, upload(wav(12), { 'X-Task': 'narrative-60s-v1' })))
  await waitForJob(call, id, 'ready')
  const record = audio + '/' + id
  const imports = record + '/transcripts'
  const sidecar: Sidecar = {
    sha256, engine: 'cohere', model: 'transcribe-2-nano', version: 'fixture-v1',
    spans: [aligned(0), aligned(5800), { startMs: 11000, endMs: 11900, speaker: 'assistant', overlap: false, text: 'Well done.' }],
  }
  expect((await post(imports, { ...sidecar, sha256: '0'.repeat(64) })).status).toBe(400)
  expect((await post(imports, { ...sidecar, spans: [aligned(9000)] })).status).toBe(400)
  const v1 = await json<Transcript>(post(imports, sidecar))
  expect(v1.metric).toMatchObject({ words: 20, pausesPer100: 5, pauses: [{ startMs: 5000, endMs: 5800 }] })
  const v2 = await json<Transcript>(post(imports, { ...sidecar, version: 'fixture-v2' }))
  expect(v1.id).not.toBe(v2.id)
  const segments = imports + '/' + v1.id + '/segments'
  const page = await json<Page<Segment>>(call(segments + '?limit=1'))
  expect(page.items.length).toBe(1)
  expect(page.next).toBeTruthy()
  const next = await json<Page<Segment>>(call(segments + '?limit=1&cursor=' + encodeURIComponent(page.next!)))
  expect(next.items[0].id).not.toBe(page.items[0].id)
  const [item, , assistant] = (await json<Page<Segment>>(call(segments))).items
  const source = { type: 'segment', id: item.id, transcriptId: v1.id }
  const bad = await post(evidence, { ...phrase, source: { ...source, id: assistant.id }, quote: 'Well done.', target: 'Well done.' })
  expect(bad.status).toBe(400)
  const { goalId } = await json<{ goalId: string }>(post(evidence, { ...phrase, source }))
  const patch = () => post(segments + '/' + item.id, {
    revision: v1.revision, text: 'I changed the words after the original review was done.',
    speaker: 'user', overlap: false,
  }, {}, 'PATCH')
  const update = await json<{ transcript: Transcript; segment: Segment }>(patch())
  expect(update.transcript.revision).toBeGreaterThan(v1.revision)
  expect(update.transcript.metric?.wpm).not.toBeNull()
  expect(update.transcript.metric?.pausesPer100).toBeNull()
  expect((await patch()).status).toBe(409)
  expect((await post(imports, sidecar)).status).toBe(409)
  const raw = await json<Page<Segment>>(call(segments + '?raw=1'))
  expect(raw.items[0].text).toBe(item.text)
  expect((await json<Page<Segment>>(call(segments))).items[0].text).toBe(update.segment.text)
  const detail = await json<RecordingDetail>(call(record))
  expect(detail.transcripts.length).toBe(2)
  expect(detail.transcripts.find(t => t.id === v2.id)?.metric?.pausesPer100).toBe(5)
  const goal = goals + '/' + goalId
  expect((await json<GoalDetail>(call(goal))).evidence).toMatchObject([
    { recordingId: id, startMs: 0, endMs: 5000, quote: phrase.quote, target: phrase.target },
  ])
  expect((await call(record, { method: 'DELETE' })).ok).toBe(true)
  for (const path of [record, record + '/audio', segments, goal]) expect((await call(path)).status).toBe(404)
}, 15_000)

test('trends compare like-for-like controlled recordings and never mix in free chat, captures or model versions', async () => {
  const { call, post } = fixture()
  const controlled = { 'X-Task': 'narrative-60s-v1' }
  async function record(frequency: number, headers: Record<string, string>, version = 'fixture-v1') {
    const { id, sha256 } = await json<Recording>(call(audio, upload(wav(11, frequency), headers)))
    await waitForJob(call, id, 'ready')
    const transcript = await json<Transcript>(post(audio + '/' + id + '/transcripts', {
      engine: 'cohere', model: 'transcribe-2-nano', version, sha256, spans: [aligned(0), aligned(5800)],
    }))
    return { id, trend: audio + '/' + id + '/trend?transcriptId=' + transcript.id }
  }
  const first = await record(400, controlled)
  const free = await record(440, {})
  await record(470, controlled, 'fixture-v2')
  await record(490, { ...controlled, 'X-Capture': 'headset' })
  await record(520, { 'X-Task': 'explanation-60s-v1' })
  const last = await record(530, controlled)
  expect((await json<{ items: Recording[] }>(call(last.trend))).items.map(row => row.id)).toEqual([first.id, last.id])
  expect((await json<{ items: Recording[] }>(call(free.trend))).items).toEqual([])
}, 30_000)

test('a long transcript stays paged, selectable by stable ID, and absent from the recording list', async () => {
  const { call, post } = fixture()
  const { id, sha256 } = await json<Recording>(call(audio, upload(wav(6))))
  await waitForJob(call, id, 'ready')
  const spans = Array.from({ length: 3000 }, (_, i) => ({
    startMs: i * 2, endMs: i * 2 + 2, text: 'sample segment ' + i, speaker: 'unknown', overlap: false,
  }))
  const path = audio + '/' + id + '/transcripts'
  const model = { sha256, engine: 'cohere', model: 'nano', version: 'timed-test' }
  const transcript = await json<Transcript>(post(path, { ...model, spans }))
  const url = path + '/' + transcript.id + '/segments?limit=100'
  const page = await json<Page<Segment>>(call(url))
  expect(page.items.length).toBe(100)
  expect(page.items[0].text).toBe('sample segment 0')
  const next = await json<Page<Segment>>(call(url + '&cursor=' + encodeURIComponent(page.next!)))
  expect(next.items[0].text).toBe('sample segment 100')
  expect((await json<Page<Segment>>(call(url))).items[0].id).toBe(page.items[0].id)
  const list = await call(audio)
  expect(list.ok).toBe(true)
  const rendered = await list.text()
  expect(rendered.length).toBeLessThan(3000)
  expect(rendered).not.toContain('sample segment')
}, 15_000)

test('chunked uploads enforce actual bytes, clean partial files and reject unsupported formats', async () => {
  const { call, dataDir } = fixture({ media: { maxBytes: 2048 } })
  const bytes = wav(1)
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, 1024))
      controller.enqueue(bytes.slice(1024, 2049))
      controller.close()
    },
  })
  const res = await call(audio, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body })
  expect(res.status).toBe(413)
  expect((await call(audio, upload(new Uint8Array(50)))).status).toBe(415)
  expect((await json<Page<Recording>>(call(audio))).items).toEqual([])
  expect(readdirSync(join(dataDir, 'media'))).toEqual([])
})

test('an offline ASR outage leaves playable audio and manual work intact through restart and retry', async () => {
  const offline = fixture({ media: { modelPath: '/missing/fixture.gguf', cli: '/missing/fixture-cli' } })
  const bytes = wav(2)
  const { id, sha256 } = await json<Recording>(offline.call(audio, upload(bytes)))
  const path = audio + '/' + id
  await waitForJob(offline.call, id, 'failed')
  expect(new Uint8Array(await (await offline.call(path + '/original')).arrayBuffer())).toEqual(bytes)
  expect((await offline.call(path + '/audio')).ok).toBe(true)
  const manual = await json<Transcript>(offline.post(path + '/transcripts', {
    sha256, engine: 'manual', model: 'human', version: '1',
    spans: [{ startMs: 100, endMs: 1000, text: 'Um, one more time.', speaker: 'user', overlap: false }],
  }))
  await offline.close()
  const { call, post } = fixture({ dataDir: offline.dataDir })
  expect((await post(path + '/retry')).status).toBe(202)
  await waitForJob(call, id, 'ready')
  expect((await post(path + '/retry')).status).toBe(409)
  const reviewed = await json<Page<Segment>>(call(path + '/transcripts/' + manual.id + '/segments'))
  expect(reviewed.items).toMatchObject([{ text: 'Um, one more time.' }])
}, 15_000)

test('provider edits and voice upgrades require workspace session, exact Origin and an enabled voice model', async () => {
  const password = 'test-password-12345', publicOrigin = 'https://lab.example.org'
  const { call, post } = fixture({ password, publicOrigin, keys:{ dashscope:'sk-no-requests' } })
  const path = '/live?model=qwen-audio-3.1-realtime-flash&topic=0'
  expect((await call('/providers')).status).toBe(401)
  expect((await call(path)).status).toBe(401)
  const login = await post('/login',{password})
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const response = await call('/providers/dashscope',{headers:{cookie}})
  const provider = await response.text()
  expect(provider).not.toContain('sk-no-requests')
  expect((await call(path,{headers:{cookie,Origin:'https://other.example.org'}})).status).toBe(403)
  expect((await call(path,{headers:{cookie}})).status).toBe(426)
  const data = {name:'百炼',revision:0,enabled:false,models:JSON.parse(provider).models}
  expect((await post('/providers/dashscope',data,{cookie},'PUT')).status).toBe(200)
  expect((await call(path,{headers:{cookie,Upgrade:'websocket'}})).status).toBe(400)
  await post('/logout',{},{cookie})
  expect((await post('/providers/dashscope/sync',{},{cookie})).status).toBe(401)
})
