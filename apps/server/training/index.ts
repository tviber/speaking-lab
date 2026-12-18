import type { Database } from 'bun:sqlite'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Attempt, GoalDetail, Source, TextSample } from '../../../packages/protocol/index.ts'
import {
  fields, groundedPair, InvalidTrainingInput, learnerText, parseCandidates, parseGoal, parseOutcome,
  parseSource, practicePrompt, retestPrompt,
} from '../../../packages/core/training.ts'
import type { Assessor } from './assessor.ts'
import {
  deleteSample, findAttempt, findGoal, goalsPage, initTraining, presentGoal, recentEvidence, results,
} from './store.ts'

export { createAssessor, type Assessor } from './assessor.ts'
export { deleteRecordingEvidence } from './store.ts'

type ResolvedSegment = {
  id: string; text: string; speaker: string; overlap: boolean; recordingId: string; startMs: number; endMs: number
}
type Options = {
  db: Database
  resolveSegment: (id: string, transcriptId: string) => ResolvedSegment | null
  clock?: () => Date
  delayHours?: number
  assessor?: Assessor
  coaching?: (id: unknown, model: unknown) => Assessor | undefined
}
type ProblemStatus = 400 | 404 | 409 | 413 | 415 | 502 | 503
class Problem extends Error {
  status: ProblemStatus
  constructor(status: ProblemStatus, message: string) {
    super(message)
    this.status = status
  }
}

function found<T>(value: T | null | undefined): T {
  if (value == null) throw new Problem(404, '未找到这条训练记录。')
  return value
}

function paging(c: Context) {
  const cursor = Number(c.req.query('cursor') ?? Number.MAX_SAFE_INTEGER)
  const limit = Number(c.req.query('limit') ?? 20)
  if (!Number.isSafeInteger(cursor) || cursor < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Problem(400, '分页参数无效，每页 1 至 100 条。')
  }
  return { cursor, limit }
}

function page<T extends { seq: number }, R>(rows: T[], limit: number, format: (row: T) => R) {
  return { items: rows.slice(0, limit).map(format), next: rows.length > limit ? String(rows[limit - 1]!.seq) : null }
}

function presentAttempt(attempt: Attempt): Attempt {
  if (attempt.response !== null) return attempt
  const { id, dueAt, prompt } = attempt
  return { id, dueAt, prompt, response: null, outcome: null }
}

export function createTraining({ db, resolveSegment, clock = () => new Date(), delayHours = 72, assessor, coaching }: Options) {
  if (!Number.isFinite(delayHours) || delayHours < 0 || delayHours > 720) throw new Error('Invalid retest delay')
  initTraining(db)
  const app = new Hono()
  const pending = new Set<string>()
  const now = () => clock().toISOString()

  app.onError((error, c) => {
    if (error instanceof Problem) return c.json({ error: error.message }, error.status)
    if (error instanceof InvalidTrainingInput) return c.json({ error: error.message }, 400)
    if (error instanceof SyntaxError) return c.json({ error: '无法读取 JSON。' }, 400)
    throw error
  })
  app.use('*', bodyLimit({ maxSize: 65_536, onError: c => c.json({ error: '请求太大。' }, 413) }))
  app.use('*', async (c, next) => {
    if (c.req.method === 'POST' && !c.req.path.endsWith('/practice') &&
      c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      throw new Problem(415, '请使用 JSON。')
    }
    await next()
  })

  function readSource(source: Source) {
    if (source.type === 'text') {
      const { text } = found(db.query<{ text: string }, [string]>('SELECT text FROM samples WHERE id=?').get(source.id))
      return { text, sampleId: source.id, recordingId: null, transcriptId: null, segmentId: null, startMs: null, endMs: null }
    }
    const span = found(resolveSegment(source.id, source.transcriptId))
    if (span.speaker !== 'user' || span.overlap) throw new Problem(400, '请先确认这是你单独说的话。')
    return {
      text: span.text, sampleId: null, recordingId: span.recordingId, transcriptId: source.transcriptId,
      segmentId: source.id, startMs: span.startMs, endMs: span.endMs,
    }
  }

  function approvedSource(source: Source, expectedText: unknown) {
    const current = readSource(source)
    if (expectedText !== undefined && expectedText !== current.text) {
      throw new Problem(409, '原文已更新，请重新核对。')
    }
    return current
  }

  app.get('/samples', c => {
    const { cursor, limit } = paging(c)
    const rows = db.query<TextSample & { seq: number }, [number, number]>(
      'SELECT seq,id,text,createdAt FROM samples WHERE seq < ? ORDER BY seq DESC LIMIT ?',
    ).all(cursor, limit + 1)
    return c.json(page(rows, limit, ({ id, text, createdAt }) => ({ id, text, createdAt })))
  })

  app.post('/samples', async c => {
    const text = learnerText(fields(await c.req.json()).text)
    const fingerprint = new Bun.CryptoHasher('sha256').update(text.normalize('NFC').replace(/\s+/gu, ' ')).digest('hex')
    const created = db.query(`INSERT INTO samples(id,fingerprint,text,createdAt)
      VALUES (?,?,?,?) ON CONFLICT(fingerprint) DO NOTHING`).run(crypto.randomUUID(), fingerprint, text, now())
    const sample = db.query<TextSample, [string]>('SELECT id,text,createdAt FROM samples WHERE fingerprint=?').get(fingerprint)!
    return c.json(sample, created.changes ? 201 : 200)
  })

  app.delete('/samples/:id', c => {
    if (!deleteSample(db, c.req.param('id'))) throw new Problem(404, '未找到这份文本。')
    return c.body(null, 204)
  })

  app.get('/goals', c => {
    const { cursor, limit } = paging(c)
    const time = now()
    return c.json(page(goalsPage(db, cursor, limit + 1), limit, row => presentGoal(row, time)))
  })

  function openGoal(id: string) {
    const row = found(findGoal(db, id))
    const goal = presentGoal(row, now())
    if (goal.status === 'ready') throw new Problem(409, '复测已到期，请先完成无提示复测。')
    return { row, goal }
  }

  app.get('/goals/:id', c => {
    const { row, goal } = openGoal(c.req.param('id'))
    const detail: GoalDetail = {
      goal, practice: practicePrompt(row.theme), evidence: recentEvidence(db, row.id), ...results(db, row.id),
    }
    return c.json(detail)
  })

  const saveEvidence = db.transaction((input: Record<string, unknown>) => {
    if (input.reviewed !== true) throw new Problem(400, '请先核对原句和目标表达。')
    const source = approvedSource(parseSource(input.source), input.expectedText)
    let id = input.goalId
    if (id === undefined || id === null) {
      const { name, kind, theme } = parseGoal(input)
      db.query('INSERT INTO goals(id,name,kind,theme) VALUES(?,?,?,?) ON CONFLICT(kind,name) DO NOTHING')
        .run(crypto.randomUUID(), name, kind, theme)
      id = db.query<{ id: string }, [string, string]>('SELECT id FROM goals WHERE kind=? AND name=?').get(kind, name)!.id
    }
    if (typeof id !== 'string' || !id.trim()) throw new Problem(400, '请选择有效的训练目标。')
    const { row } = openGoal(id)
    const { quote, target } = groundedPair(input, source.text, row.kind)
    const saved = db.query(`INSERT INTO evidence
      (id,goalId,sampleId,recordingId,transcriptId,segmentId,startMs,endMs,quote,target,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
      .run(crypto.randomUUID(), id, source.sampleId, source.recordingId, source.transcriptId,
        source.segmentId, source.startMs, source.endMs, quote, target, now())
    return { goalId: id, duplicate: !saved.changes }
  })
  app.post('/evidence', async c => {
    const result = saveEvidence(fields(await c.req.json()))
    return c.json(result, result.duplicate ? 200 : 201)
  })

  const practice = db.transaction((id: string) => {
    const goal = found(findGoal(db, id))
    if (goal.attemptId) return { scheduled: { id: goal.attemptId, dueAt: goal.dueAt! }, created: false }
    const source = found(db.query<{ id: string }, [string]>(
      'SELECT id FROM evidence WHERE goalId=? ORDER BY seq DESC LIMIT 1',
    ).get(id))
    const rounds = db.query<{ count: number }, [string]>('SELECT count(*) AS count FROM attempts WHERE goalId=?').get(id)!
    const time = clock()
    const scheduled = { id: crypto.randomUUID(), dueAt: new Date(time.getTime() + delayHours * 3_600_000).toISOString() }
    db.query('INSERT INTO attempts(id,goalId,evidenceId,practicedAt,dueAt,prompt) VALUES(?,?,?,?,?,?)')
      .run(scheduled.id, id, source.id, time.toISOString(), scheduled.dueAt, retestPrompt(goal.theme, rounds.count))
    return { scheduled, created: true }
  })
  app.post('/goals/:id/practice', c => {
    const { scheduled, created } = practice(c.req.param('id'))
    return c.json(scheduled, created ? 201 : 200)
  })

  function due(id: string) {
    const attempt = found(findAttempt(db, id))
    const time = now()
    if (attempt.dueAt > time) throw new Problem(409, '还没到复测时间。')
    // An old result link must not disclose the target of a new blind retest.
    if (attempt.outcome && db.query(`SELECT 1 FROM attempts WHERE
      goalId=(SELECT goalId FROM attempts WHERE id=?) AND outcome IS NULL AND response IS NULL AND dueAt<=?`).get(id, time)) {
      throw new Problem(409, '请先完成新的无提示复测。')
    }
    return attempt
  }
  app.get('/attempts/:id', c => c.json(presentAttempt(due(c.req.param('id')))))
  app.post('/attempts/:id/answer', async c => {
    const response = learnerText(fields(await c.req.json()).response)
    const attempt = due(c.req.param('id'))
    if (attempt.response !== null && attempt.response !== response) throw new Problem(409, '不能覆盖复测回答。')
    const saved = db.query('UPDATE attempts SET response=?, answeredAt=? WHERE id=? AND response IS NULL')
      .run(response, now(), attempt.id)
    return c.json({ ...attempt, response }, saved.changes ? 201 : 200)
  })
  app.post('/attempts/:id/outcome', async c => {
    const outcome = parseOutcome(fields(await c.req.json()).outcome)
    const attempt = due(c.req.param('id'))
    if (attempt.response === null) throw new Problem(409, '请先提交复测回答。')
    if (attempt.outcome && attempt.outcome !== outcome) throw new Problem(409, '不能覆盖复测结果。')
    db.query('UPDATE attempts SET outcome=? WHERE id=? AND outcome IS NULL').run(outcome, attempt.id)
    return c.json({ ...attempt, outcome })
  })

  app.post('/candidates', async c => {
    const input = fields(await c.req.json())
    const review = input.provider === undefined && input.model === undefined
      ? assessor : coaching?.(input.provider,input.model)
    if (!review) throw new Problem(503, '评测模型不可用，请检查服务设置或手动添加。')
    if (input.consent !== true) throw new Problem(400, '请先同意将选中的文本发送给评测服务。')
    const source = parseSource(input.source)
    const key = JSON.stringify(source)
    const { text } = approvedSource(source, input.expectedText)
    if (text.length > 12_000) throw new Problem(413, '请选择更短的片段。')
    if (pending.has(key) || pending.size >= 2) throw new Problem(409, '正在生成建议，请稍后再试。')
    pending.add(key)
    try {
      const items = parseCandidates(await review(text), text).slice(0,2)
      if (readSource(source).text !== text) throw new Problem(409, '原文已发生变化，请重新分析。')
      return c.json({ items })
    } catch (error) {
      if (error instanceof Problem) throw error
      throw new Problem(502, '未收到可核对的建议，没有保存任何内容。')
    } finally {
      pending.delete(key)
    }
  })
  return app
}
