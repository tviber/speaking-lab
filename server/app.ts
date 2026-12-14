import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createTrainingRoutes } from './training.ts'
import type { TrainingAssessor } from './training-candidates.ts'
import {
  InputError, OUTCOMES, TRAINING, checkEvidence, ownSpeech, record, validateAssessment,
} from './domain.ts'
import type { Assessor, Outcome } from './domain.ts'
import type { Card, Store } from './store.ts'

type Options = {
  store: Store
  assessor?: Assessor
  trainingAssessor?: TrainingAssessor
  clock?: () => Date
  delayHours?: number
  recordings?: Hono
  deleteSession?: (id: string) => boolean
}

export function createApp({ store, assessor, trainingAssessor, clock = () => new Date(), delayHours = 72, recordings, deleteSession }: Options) {
  const app = new Hono()
  const pending = new Set<string>()
  const now = () => clock().toISOString()
  const invalid = (error: string, status: 400 | 403 | 404 | 409 | 413 | 415 | 502 | 503) =>
    Response.json({ error }, { status })
  const notFound = () => invalid('没有找到这次会话或练习。', 404)
  const cardConflict = () => invalid('这次会话已保存练习。', 409)
  const result = (card: Card) => ({
    response: card.response, submitted_at: card.submitted_at, outcome: card.outcome,
  })

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('Cross-Origin-Resource-Policy', 'same-origin')
    if (c.req.header('Sec-Fetch-Site') === 'cross-site') return invalid('只允许本机页面访问。', 403)
    if (!['GET', 'HEAD'].includes(c.req.method)) {
      const origin = c.req.header('Origin')
      if (origin) {
        try {
          // Both supported local web ports can call through the development proxy.
          const url = new URL(origin)
          if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol) ||
              !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
            return c.json({ error: '只允许本机页面写入。' }, 403)
          }
        } catch {
          return c.json({ error: '只允许本机页面写入。' }, 403)
        }
      }
    }
    await next()
  })
  if (recordings) app.route('/api/recordings', recordings)
  app.use('/api/*', async (c, next) => {
    if (c.req.method === 'POST' &&
          c.req.header('Content-Type')?.split(';')[0]?.trim() !== 'application/json') {
      return invalid('请使用 JSON 请求。', 415)
    }
    await next()
  })
  app.use('/api/*', bodyLimit({
    maxSize: 65_536,
    onError: () => invalid('请求过大。', 413),
  }))
  app.onError((error, c) => {
    if (error instanceof InputError) return invalid(error.message, 400)
    if (error instanceof SyntaxError) return invalid('请求不是有效的 JSON。', 400)
    return c.json({ error: '本地服务出错，请重试。' }, 500)
  })

  app.get('/api/config', (c) => c.json({ aiAvailable: Boolean(assessor), delayHours }))
  app.get('/api/sessions', (c) => c.json({ sessions: store.list(now()) }))
  app.post('/api/sessions', async (c) => {
    const transcript = ownSpeech(record(await c.req.json()).transcript)
    const saved = store.add(transcript, now())
    return c.json(saved, saved.duplicate ? 200 : 201)
  })
  app.get('/api/sessions/:id', (c) => {
    const id = c.req.param('id')
    const session = store.session(id)
    if (!session) return notFound()
    const card = store.card(id)
    return c.json({
      session, assessment: store.assessment(id) ?? null,
      card: card ? {
        quote: card.quote, correction: card.correction, practiced_at: card.practiced_at,
        due_at: card.due_at, submitted_at: card.submitted_at, outcome: card.outcome,
        source: card.source, model: card.model, rubric: card.rubric,
      } : null,
      training: TRAINING,
    })
  })
  app.delete('/api/sessions/:id', (c) =>
    (deleteSession ?? store.delete)(c.req.param('id')) ? c.body(null, 204) : notFound())

  app.post('/api/sessions/:id/analyze', async (c) => {
    const id = c.req.param('id')
    const session = store.session(id)
    if (!session) return notFound()
    if (!assessor) return invalid('尚未配置 AI，可手动添加原句和改法。', 503)
    if (record(await c.req.json()).consent !== true) return invalid('请先确认将这段转录发送给评测服务。', 400)
    const saved = store.assessment(id)
    if (saved) return c.json(saved)
    if (pending.has(id)) return invalid('这段转录正在分析，请稍后刷新。', 409)
    pending.add(id)
    try {
      const assessment = validateAssessment(await assessor.analyze(session.transcript), session.transcript)
      if (!store.session(id)) return notFound()
      return c.json(store.saveAssessment(id, assessment, assessor.model, now()))
    } catch {
      return invalid('没有收到可核对的评测结果。可重试或手动记录；没有保存为错误。', 502)
    } finally {
      pending.delete(id)
    }
  })

  app.post('/api/sessions/:id/card', async (c) => {
    const id = c.req.param('id')
    const session = store.session(id)
    if (!session) return notFound()
    const evidence = checkEvidence(await c.req.json(), session.transcript)
    const existing = store.card(id)
    if (existing && (existing.quote !== evidence.quote || existing.correction !== evidence.correction)) {
      return cardConflict()
    }
    const card = store.makeCard(id, evidence, now())
    return c.json({ created_at: card.created_at }, existing ? 200 : 201)
  })
  app.post('/api/sessions/:id/practice', (c) => {
    const id = c.req.param('id')
    if (!store.card(id)) return notFound()
    const time = clock()
    const due = new Date(time.getTime() + delayHours * 3600_000).toISOString()
    return c.json({ due_at: store.practice(id, time.toISOString(), due).due_at })
  })

  app.get('/api/sessions/:id/retest', (c) => {
    const card = store.card(c.req.param('id'))
    if (!card) return notFound()
    if (!card.due_at || card.due_at > now()) return invalid('请先完成练习，并等待复测到期。', 409)
    return c.json({ prompt: card.prompt, ...result(card) })
  })
  app.post('/api/sessions/:id/retest', async (c) => {
    const id = c.req.param('id')
    const response = ownSpeech(record(await c.req.json()).response)
    const card = store.card(id)
    if (!card) return notFound()
    const time = now()
    if (!card.due_at || card.due_at > time) return invalid('请先完成练习，并等待复测到期。', 409)
    if (card.response !== null && card.response !== response) return invalid('复测回答已经记录，不能覆盖。', 409)
    return c.json(result(store.recordRetest(id, response, time)), card.response === null ? 201 : 200)
  })
  app.post('/api/sessions/:id/outcome', async (c) => {
    const id = c.req.param('id')
    const value = record(await c.req.json()).outcome
    if (!OUTCOMES.includes(value as Outcome)) return invalid('请选择有效的复测结果。', 400)
    const card = store.card(id)
    if (!card) return notFound()
    if (!card.submitted_at) return invalid('请先保存复测回答。', 409)
    if (card.outcome && card.outcome !== value) return invalid('复测结果已经保存，不能覆盖。', 409)
    return c.json(result(store.outcome(id, value as Outcome)))
  })
  app.route('/api/training', createTrainingRoutes(store.database, { clock, delayHours, trainingAssessor }))
  app.all('/api/*', (c) => c.json({ error: '没有这个接口。' }, 404))
  return app
}
