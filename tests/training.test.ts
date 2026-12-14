import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openAITraining } from '../server/training-candidates.ts'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from '../server/app.ts'
import { createStore } from '../server/store.ts'
import { migrateTraining } from '../server/training-db.ts'

const epoch = '2026-12-01T12:00:00.000Z'
const post = (body: unknown) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const sample = {
  kind: 'chunk', name: '表达频率', theme: 'frequency', reviewed: true,
  quote: 'once every three attempts', target: 'once every three attempts',
}

test('v1 upgrade is repeatable; existing and future cards keep a single live outcome', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sl-training-'))
  const path = join(root, 'db.sqlite')
  let store = createStore(path)
  try {
    const make = (word: string) => {
      const { session } = store.add('Yesterday I go ' + word, epoch)
      store.makeCard(session.id, { quote: 'I go', correction: 'I went' }, epoch)
      store.practice(session.id, epoch, epoch)
      store.recordRetest(session.id, 'Yesterday I went out.', epoch)
      store.outcome(session.id, 'independent')
      return session.id
    }
    const first = make('home')
    createApp({ store })
    const second = make('away')
    store.close()
    store = createStore(path)
    const app = createApp({ store })
    const detail = await (await app.request('/api/training/goals/past-v1')).json() as {
      evidence: unknown[]; history: { outcome: string }[]
    }
    assert.equal(detail.evidence.length, 2)
    assert.deepEqual(detail.history.map(h => h.outcome), ['independent', 'independent'])
    assert.equal(store.card(first)?.response, 'Yesterday I went out.')
    store.delete(first)
    assert.equal((await app.request('/api/training/goals/past-v1')).status, 200)
    store.delete(second)
    assert.equal((await app.request('/api/training/goals/past-v1')).status, 404)
    make('further')
    assert.equal((await app.request('/api/training/goals/past-v1')).status, 200)
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('migration rolls all DDL back on invalid legacy database', () => {
  const db = new DatabaseSync(':memory:')
  try {
    assert.throws(() => migrateTraining(db))
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'training_%'").get()?.n, 0)
  } finally { db.close() }
})

test('reviewed evidence is grounded, reusable across sessions and deduplicated', async () => {
  const store = createStore(':memory:')
  try {
    const app = createApp({ store })
    const a = store.add('I can do it once every three attempts.', epoch).session.id
    const b = store.add('I hit it once every three attempts.', epoch).session.id
    const body = { ...sample, session_id: a }
    const save = (data: unknown) => app.request('/api/training/evidence', post(data))
    for (const patch of [{ reviewed: false }, { quote: 'invented' }, { theme: '__proto__' }, { kind: 'grammar' }]) {
      assert.equal((await save({ ...body, ...patch })).status, 400)
    }
    const first = await save(body)
    assert.equal(first.status, 201)
    const { goal_id } = await first.json() as { goal_id: string }
    assert.equal((await save(body)).status, 200)
    assert.equal((await save({ ...body, goal_id, session_id: b })).status, 201)
    assert.equal((await save({ ...body, kind: 'collocation', name: '尝试', quote: 'do it', target: 'manage it' })).status, 201)
    const list = async () => (await (await app.request('/api/training/goals')).json() as {
      goals: { id: string; session_count: number; evidence_count: number }[]
    }).goals
    const goals = await list()
    assert.equal(goals.length, 2)
    assert.equal(goals.find(g => g.id === goal_id)?.evidence_count, 2)
    assert.equal(goals.find(g => g.id === goal_id)?.session_count, 2)
    store.delete(a)
    assert.deepEqual((await list()).map(g => [g.id, g.evidence_count]), [[goal_id, 1]])
    store.delete(b)
    assert.deepEqual(await list(), [])
  } finally { store.close() }
})

test('timed blind queue withholds target, rotates topics and keeps immutable separate attempts', async () => {
  const store = createStore(':memory:')
  try {
    let time = new Date(epoch)
    const app = createApp({ store, clock: () => time })
    const session_id = store.add('I used to do it once every three attempts.', epoch).session.id
    const { goal_id } = await (await app.request('/api/training/evidence', post({ ...sample, session_id }))).json() as { goal_id: string }
    const goal = '/api/training/goals/' + goal_id
    const prompts = new Set<string>()
    const results = ['not_observed', 'independent', 'prompted', 'incorrect']
    for (const outcome of results) {
      const start = await app.request(goal + '/practice', post({}))
      assert.equal(start.status, 201)
      const scheduled = await start.json() as { id: string; due_at: string }
      assert.deepEqual(await (await app.request(goal + '/practice', post({}))).json(), scheduled)
      assert.equal(Date.parse(scheduled.due_at) - time.getTime(), 72 * 3600_000)
      const path = '/api/training/attempts/' + scheduled.id
      const answer = post({ response: 'I usually get it right every third time.' })
      assert.equal((await app.request(path)).status, 409)
      assert.equal((await app.request(path + '/response', answer)).status, 409)
      time = new Date(scheduled.due_at)
      const blind = await (await app.request(path)).json() as { prompt: string }
      assert.deepEqual(Object.keys(blind), ['prompt'])
      assert.ok(!blind.prompt.includes(sample.target))
      prompts.add(blind.prompt)
      const board = await (await app.request('/api/training/goals')).text()
      assert.ok(!board.includes(sample.name) && !board.includes(sample.quote))
      assert.equal((await app.request(goal)).status, 409)
      const dueConflict = await app.request('/api/training/evidence', post({ ...sample, session_id }))
      assert.equal(dueConflict.status, 409)
      assert.match(await dueConflict.text(), /复测已到期/)
      assert.equal((await app.request(path + '/outcome', post({ outcome }))).status, 409)
      assert.equal((await app.request(path + '/response', answer)).status, 201)
      assert.equal((await app.request(path + '/response', answer)).status, 200)
      assert.equal((await app.request(path + '/response', post({ response: 'overwrite' }))).status, 409)
      assert.equal((await (await app.request(path)).json() as { target: string }).target, sample.target)
      assert.equal((await app.request(path + '/outcome', post({ outcome: 'ok' }))).status, 400)
      assert.equal((await app.request(path + '/outcome', post({ outcome }))).status, 200)
      assert.equal((await app.request(path + '/outcome', post({ outcome: outcome === 'incorrect' ? 'prompted' : 'incorrect' }))).status, 409)
    }
    assert.equal(prompts.size, 2)
    const detail = await (await app.request(goal)).json() as { history: { outcome: string }[] }
    assert.deepEqual(detail.history.map(h => h.outcome), results.reverse())
    store.delete(session_id)
    assert.equal(store.database.prepare('SELECT count(*) AS n FROM training_attempts').get()?.n, 0)
  } finally { store.close() }
})

test('AI training suggestions send only opted-in transcript, reject inventions and remain unsaved drafts', async () => {
  const store = createStore(':memory:')
  try {
    const transcript = 'I can success once every three attempts.'
    const id = store.add(transcript, epoch).session.id
    const path = '/api/training/sessions/' + id + '/candidate'
    const manual = createApp({ store })
    assert.equal((await manual.request(path, post({ consent: true }))).status, 503)
    let calls = 0
    const transport: typeof fetch = async (url, options) => {
      calls++
      assert.equal(url, 'https://api.openai.com/v1/responses')
      const body = JSON.parse(String(options?.body))
      assert.equal(body.store, false)
      assert.equal(body.model, 'test-model')
      assert.deepEqual(JSON.parse(body.input), { transcript })
      assert.deepEqual(body.text.format.schema.properties.kind.enum, ['grammar', 'collocation', 'chunk', 'none'])
      const proposal = [
        { ...sample, quote: 'invented' },
        { ...sample, kind: 'grammar' },
        { ...sample, kind: 'grammar', quote: 'I can success', target: 'I can succeed' },
        { ...sample, kind: 'collocation', quote: 'can success', target: 'can succeed' },
        sample,
        { kind: 'none' },
      ][calls - 1]
      return Response.json({ status: 'completed', output: [
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(proposal) }] },
      ] })
    }
    const app = createApp({ store, trainingAssessor: openAITraining('fake', 'test-model', transport) })
    const ask = () => app.request(path, post({ consent: true, transcript: 'client cannot substitute this' }))
    assert.equal((await app.request(path, post({ consent: 'true' }))).status, 400)
    assert.equal(calls, 0)
    assert.equal((await ask()).status, 502)
    assert.equal((await ask()).status, 502)
    for (const kind of ['grammar', 'collocation', 'chunk']) {
      const r = await ask()
      assert.equal(r.status, 200)
      const { candidate } = await r.json() as { candidate: { kind: string; reviewed?: unknown } }
      assert.equal(candidate.kind, kind)
      assert.equal(candidate.reviewed, undefined)
      assert.equal((await app.request('/api/training/evidence', post({ ...candidate, session_id: id }))).status, 400)
    }
    assert.deepEqual(await (await ask()).json(), { candidate: null, model: 'test-model' })
    assert.equal(calls, 6)
    assert.equal(store.database.prepare('SELECT count(*) AS n FROM training_goals').get()?.n, 0)
    assert.equal(store.database.prepare('SELECT count(*) AS n FROM training_evidence').get()?.n, 0)
    assert.equal(store.assessment(id), undefined)
  } finally { store.close() }
})
