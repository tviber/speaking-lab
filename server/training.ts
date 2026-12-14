import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { InputError, OUTCOMES, TRAINING, checkEvidence, nonempty, ownSpeech, record } from './domain.ts'
import type { Outcome } from './domain.ts'
import { validateCandidate, type TrainingAssessor } from './training-candidates.ts'
import { migrateTraining, transaction } from './training-db.ts'

const topics = {
  past: [TRAINING, '讲一次旅行途中计划有变的经历。你怎么处理的？后来发生了什么？', '回忆一次临时帮人解决问题的经历，讲清起因、过程和结果。'],
  frequency: ['用英语对比一项运动刚开始练和现在的成功频率，举出大致数字。', '你打网球时，通常发几次球能成功进一次？最近有变化吗？', '你刚开始做面包时，大概试几次才有一次烤得满意？现在呢？'],
  motion: ['向朋友解释一个运动动作。说清身体的位置、移动方向和先后顺序。', '向搬家师傅解释怎样把一件大家具搬过狭窄的转角。', '教一个没搭过帐篷的人如何移动、展开和固定支架。'],
  ability: ['说说最近学会的一项运动技能，哪些动作你能做，哪些还做不到？', '向朋友介绍一个新软件。它可以帮你做什么，又有哪些限制？', '如果明天去陌生城市独自旅行，你能自己处理哪些事，哪些需要帮助？'],
  general: ['结合一次日常经历，把这条表达自然地说进一个小故事。', '朋友第一次到你的城市旅行，有什么容易忽略的事？举例说明。', '向同事解释你是怎样学会一项新技能的，举一个具体例子。'],
}
type Theme = keyof typeof topics
type Goal = { id: string; name: string; kind: string; theme: Theme }
type Attempt = { id: string; due_at: string; prompt: string; response: string | null; outcome: Outcome | null; submitted_at: string | null; name: string; target: string; quote: string }
type Options = { trainingAssessor?: TrainingAssessor; delayHours?: number; clock?: () => Date }
const problem = (error: string, status: 400 | 404 | 409) => Response.json({ error }, { status })
const missing = () => problem('未找到这条训练记录。', 404)
const conflict = () => problem('这一步尚未开放或已提交。请刷新训练记录。', 409)
const validKinds = ['simple_past', 'grammar', 'collocation', 'chunk']

function goalFields(body: Record<string, unknown>): Goal {
  const kind = nonempty(body.kind, 24)
  if (!validKinds.includes(kind)) throw new InputError('请选择训练类型。')
  if (kind === 'simple_past') return { id: 'past-v1', name: '一般过去时', kind, theme: 'past' }
  const theme = nonempty(body.theme ?? 'general', 32)
  if (!Object.hasOwn(topics, theme)) throw new InputError('请选择练习情境。')
  return { id: randomUUID(), kind, name: nonempty(body.name, 100).replace(/\s+/g, ' '), theme: theme as Theme }
}

export function createTrainingRoutes(database: DatabaseSync | string, { trainingAssessor, delayHours = 72, clock = () => new Date() }: Options = {}) {
  if (!Number.isFinite(delayHours) || delayHours < 0 || delayHours > 720) throw new Error('Invalid retest delay')
  const db = typeof database === 'string' ? new DatabaseSync(database) : database
  const close = () => { if (typeof database === 'string') db.close() }
  try { migrateTraining(db) } catch (error) { close(); throw error }
  const app = new Hono()
  app.onError((error) => {
    if (error instanceof InputError) return problem(error.message, 400)
    if (error instanceof SyntaxError) return problem('请输入有效的 JSON。', 400)
    throw error
  })
  const goal = (id: string) => db.prepare('SELECT * FROM training_goals WHERE id=?').get(id) as Goal | undefined
  const pending = (id: string) => db.prepare(`SELECT id,due_at,submitted_at FROM training_attempts
    WHERE goal_id=? AND outcome IS NULL`).get(id)
  const attempt = (id: string) => db.prepare(`SELECT a.*,g.name,e.quote,e.target FROM training_attempts a
    JOIN training_goals g ON g.id=a.goal_id JOIN training_evidence e ON e.id=a.evidence_id
    WHERE a.id=?`).get(id) as Attempt | undefined

  app.get('/goals', (c) => {
    const now = clock().toISOString()
    const goals = db.prepare(`SELECT g.id, g.kind, g.name, g.theme, count(*) AS evidence_count,
        count(DISTINCT e.session_id) AS session_count, max(e.created_at) AS latest,
        a.id AS attempt_id, a.due_at, a.submitted_at
      FROM training_goals g JOIN training_evidence e ON e.goal_id=g.id
      LEFT JOIN training_attempts a ON a.goal_id=g.id AND a.outcome IS NULL
      GROUP BY g.id ORDER BY latest DESC, g.id`).all()
    return c.json({ delayHours, aiAvailable: Boolean(trainingAssessor), goals: goals.map(g => {
      const ready = typeof g.due_at === 'string' && g.due_at <= now
      if (ready && !g.submitted_at) return { id: g.id, status: 'ready', attempt_id: g.attempt_id, due_at: g.due_at }
      return { ...g, status: g.submitted_at ? 'submitted' : g.due_at ? 'waiting' : 'practice' }
    }) })
  })
  const suggesting = new Set<string>()
  app.post('/sessions/:id/candidate', async c => {
    const id = c.req.param('id')
    if (!trainingAssessor) return c.json({ error: '未配置 AI，可改为手动标记。' }, 503)
    if (record(await c.req.json()).consent !== true) return problem('请先同意发送当前会话的转录。', 400)
    const session = db.prepare('SELECT transcript FROM sessions WHERE id=?').get(id)
    if (!session) return missing()
    if (suggesting.has(id)) return problem('正在生成候选，请稍后再试。', 409)
    suggesting.add(id)
    try {
      const text = String(session.transcript)
      const proposal = validateCandidate(await trainingAssessor.analyze(text), text)
      if (!db.prepare('SELECT 1 FROM sessions WHERE id=?').get(id)) return missing()
      return c.json({ candidate: proposal, model: trainingAssessor.model })
    } catch {
      return c.json({ error: '没有收到可核对的建议，未保存任何内容。可以重试或手动标记。' }, 502)
    } finally { suggesting.delete(id) }
  })
  app.post('/evidence', async (c) => {
    const b = record(await c.req.json())
    if (b.reviewed !== true) throw new InputError('请先核对原句和训练目标。')
    const sessionId = nonempty(b.session_id, 128)
    const session = db.prepare('SELECT transcript FROM sessions WHERE id=?').get(sessionId)
    if (!session) return missing()
    const quote = nonempty(b.quote, 320)
    if (!String(session.transcript).includes(quote)) throw new InputError('请逐字复制原句。')
    const target = nonempty(b.target, 320)
    const existing = b.goal_id ? goal(nonempty(b.goal_id, 128)) : undefined
    if (b.goal_id && !existing) return missing()
    const proposed = existing ?? goalFields(b)
    if (proposed.kind !== 'chunk') checkEvidence({ quote, correction: target }, String(session.transcript))
    return transaction(db, () => {
      db.prepare('INSERT INTO training_goals VALUES(?,?,?,?) ON CONFLICT(kind,name) DO NOTHING')
        .run(proposed.id, proposed.kind, proposed.name, proposed.theme)
      const saved = db.prepare('SELECT * FROM training_goals WHERE kind=? AND name=?')
        .get(proposed.kind, proposed.name) as Goal
      const active = pending(saved.id)
      if (active && !active.submitted_at && String(active.due_at) <= clock().toISOString()) {
        return problem('这个目标的无提示复测已到期。请返回目标列表完成复测，再添加证据。', 409)
      }
      const created = db.prepare(`INSERT INTO training_evidence VALUES (?,?,?,?,?,?)
        ON CONFLICT(session_id,goal_id,quote,target) DO NOTHING`)
        .run(randomUUID(), sessionId, saved.id, quote, target, clock().toISOString())
      return c.json({ goal_id: saved.id, duplicate: !created.changes }, created.changes ? 201 : 200)
    })
  })
  app.get('/goals/:id', (c) => {
    const id = c.req.param('id')
    const saved = goal(id)
    if (!saved) return missing()
    const active = pending(id)
    if (active && !active.submitted_at && String(active.due_at) <= clock().toISOString()) return conflict()
    const evidence = db.prepare(`SELECT id,session_id,quote,target,created_at FROM training_evidence
      WHERE goal_id=? ORDER BY created_at DESC,rowid DESC`).all(id)
    const history = db.prepare(`SELECT practiced_at,submitted_at,outcome,source FROM training_history
      WHERE goal_id=? ORDER BY submitted_at DESC`).all(id)
    return c.json({ goal: saved, evidence, history, active: active ?? null, practice: topics[saved.theme][0] })
  })
  app.post('/goals/:id/practice', (c) => transaction(db, () => {
    const id = c.req.param('id')
    const saved = goal(id)
    if (!saved) return missing()
    const active = pending(id)
    if (active) return c.json(active)
    const evidence = db.prepare(`SELECT id FROM training_evidence WHERE goal_id=?
      ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(id)
    if (!evidence) return missing()
    const prior = Number(db.prepare('SELECT count(*) AS n FROM training_attempts WHERE goal_id=?').get(id)?.n)
    const now = clock()
    const due = new Date(now.getTime() + delayHours * 3600_000).toISOString()
    const prompt = topics[saved.theme][1 + prior % 2]!
    const attemptId = randomUUID()
    db.prepare(`INSERT INTO training_attempts(id,evidence_id,goal_id,practiced_at,due_at,prompt)
      VALUES(?,?,?,?,?,?)`).run(attemptId, evidence.id, id, now.toISOString(), due, prompt)
    return c.json({ id: attemptId, due_at: due, submitted_at: null }, 201)
  }))
  app.get('/attempts/:id', (c) => {
    const a = attempt(c.req.param('id'))
    if (!a) return missing()
    if (a.due_at > clock().toISOString()) return conflict()
    if (!a.submitted_at) return c.json({ prompt: a.prompt })
    return c.json({ prompt: a.prompt, response: a.response, outcome: a.outcome,
      name: a.name, quote: a.quote, target: a.target })
  })
  app.post('/attempts/:id/response', async (c) => {
    const response = ownSpeech(record(await c.req.json()).response)
    const a = attempt(c.req.param('id'))
    if (!a) return missing()
    const now = clock().toISOString()
    if (a.due_at > now || (a.response !== null && a.response !== response)) return conflict()
    const saved = db.prepare(`UPDATE training_attempts SET response=?,submitted_at=?
      WHERE id=? AND response IS NULL`).run(response, now, a.id)
    return c.json({ id: a.id }, saved.changes ? 201 : 200)
  })
  app.post('/attempts/:id/outcome', async (c) => {
    const outcome = record(await c.req.json()).outcome as Outcome
    if (!OUTCOMES.includes(outcome)) throw new InputError('请选择本次复测结果。')
    const a = attempt(c.req.param('id'))
    if (!a) return missing()
    if (!a.submitted_at || (a.outcome && a.outcome !== outcome)) return conflict()
    db.prepare('UPDATE training_attempts SET outcome=? WHERE id=? AND outcome IS NULL').run(outcome, a.id)
    return c.json({ outcome })
  })
  return Object.assign(app, { close })
}
