import { useEffect, useRef, useState } from 'react'
import './training.css'

const base = '/api/training'
const kinds = { grammar: '语法', collocation: '搭配', chunk: '可复用语块', simple_past: '一般过去时' }
const themes = { frequency: '描述频率', motion: '描述动作', ability: '表达能力与限制', past: '讲述过去', general: '日常交流' }
const outcomes = { independent: '独立使用正确', prompted: '提示后正确', incorrect: '尝试了但仍有误', not_observed: '未观察到' }
type Outcome = keyof typeof outcomes
type Goal = { id: string; name: string; kind: keyof typeof kinds }
type Summary = Goal & { evidence_count: number; session_count: number; attempt_id: string | null;
  status: 'ready' | 'waiting' | 'submitted' | 'practice'; due_at: string | null }
type Board = { goals: Summary[]; delayHours: number; aiAvailable: boolean }
type Evidence = { id: string; session_id: string; quote: string; target: string; created_at: string }
type Detail = { goal: Goal; evidence: Evidence[]; practice: string;
  history: { outcome: Outcome; submitted_at: string; source: string }[]
  active: { id: string; due_at: string; submitted_at: string | null } | null }
type Retest = { prompt: string; response?: string; target?: string; name?: string; outcome?: Outcome }
type Source = { recordingId: string | null; spans: { startMs: number; endMs: number; text: string }[] }
type View = { kind: 'list' } | { kind: 'create'; sessionId?: string; quote?: string }
  | { kind: 'detail' | 'retest'; id: string }
type Go = (view: View) => void
const format = (date: string) => new Date(date).toLocaleString('zh-CN')

async function request<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, body === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '读取失败，请重试。')
  return data
}
function useRead<T>(url: string): {data?: T; error?: string} {
  const [state, set] = useState<{ url: string; data?: T; error?: string }>()
  useEffect(() => {
    if (!url) return
    const ctrl = new AbortController()
    request<T>(url, undefined, ctrl.signal).then(data => {
      if (!ctrl.signal.aborted) set({ url, data })
    }).catch(error => { if (!ctrl.signal.aborted) set({ url, error: error.message }) })
    return () => ctrl.abort()
  }, [url])
  return state?.url === url ? state : {}
}
function useSubmit() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await task() } catch (e) { setError(e instanceof Error ? e.message : '操作失败。') }
    finally { setBusy(false) }
  }
  return { busy, run, notice: error && <p role="alert" className="error">{error}</p> }
}

function Clip({ sessionId, quote }: { sessionId: string; quote: string }) {
  const { data } = useRead<Source>('/api/recordings/session/' + encodeURIComponent(sessionId))
  const audio = useRef<HTMLAudioElement>(null)
  const [error, setError] = useState(false)
  if (!data?.recordingId || !quote.trim()) return null
  // Resolve against the reviewed snapshot, never against later ASR edits.
  const text = data.spans.map(s => s.text).join('\n')
  const start = text.indexOf(quote.trim())
  if (start < 0) return null
  if (start !== text.lastIndexOf(quote.trim())) return <small>这段文字重复出现，请在录音页核对具体位置。</small>
  let offset = 0
  const spans = data.spans.filter(s => {
    const match = offset < start + quote.trim().length && offset + s.text.length > start
    offset += s.text.length + 1
    return match
  })
  if (!spans.length) return null
  const from = spans[0]!.startMs / 1000
  const to = spans.at(-1)!.endMs / 1000
  return <div className="training-clip">
    <button className="link" type="button" onClick={() => {
      if (!audio.current) return
      const player = audio.current
      if (!player.paused) { player.pause(); return }
      player.currentTime = from
      void player.play().catch(() => setError(true))
    }}>播放 / 暂停原音 · {from.toFixed(1)}–{to.toFixed(1)} 秒</button>
    <audio ref={audio} preload="none" src={'/api/recordings/' + encodeURIComponent(data.recordingId) + '/audio'}
      onTimeUpdate={e => { if (e.currentTarget.currentTime >= to) e.currentTarget.pause() }} />
    {error && <small>无法播放，请到录音页检查原文件。</small>}
  </div>
}

type Candidate = Pick<Goal, 'name' | 'kind'> & { quote: string; target: string; theme: string }
function Suggestion({ id, apply }: { id: string; apply: (candidate: Candidate) => void }) {
  const [consent, setConsent] = useState(false)
  const [result, setResult] = useState<{ candidate: Candidate | null; model: string }>()
  const action = useSubmit()
  const candidate = result?.candidate
  return <div className="analyze">
    <label className="check"><input type="checkbox" checked={consent} disabled={action.busy}
      onChange={e => setConsent(e.target.checked)} />同意仅将上方本次会话转录发给 OpenAI，不发送录音</label>
    <button type="button" className="secondary" disabled={!consent || action.busy}
      onClick={() => void action.run(async () => {
        setResult(undefined)
        setConsent(false)
        setResult(await request(base + '/sessions/' + encodeURIComponent(id) + '/candidate', { consent }))
      })}>{action.busy ? '正在生成…' : '建议一个训练目标'}</button>
    {action.notice}
    {candidate ? <div className="notice">
      <p>{kinds[candidate.kind]} · {candidate.name}（仅供核对，未入库）</p>
      <blockquote lang="en">{candidate.quote}{candidate.quote !== candidate.target && <><br />→ {candidate.target}</>}</blockquote>
      <button className="link" type="button" onClick={() => {
        apply(candidate)
        setResult(undefined)
      }}>填入下方表单，核对后再保存</button>
    </div> : result && <p role="status">没有合适的候选，无需硬找错误。</p>}
  </div>
}

function Create({ go, sessionId, quote: prefill }: { go: Go; sessionId?: string; quote?: string }) {
  const board = useRead<Board>(base + '/goals')
  const sessions = useRead<{ sessions: { id: string; excerpt: string; created_at: string }[] }>('/api/sessions')
  const [selected, select] = useState(sessionId || '')
  const id = selected || sessions.data?.sessions[0]?.id
  const detail = useRead<{ session: { transcript: string } }>(id ? '/api/sessions/' + encodeURIComponent(id) : '')
  const [quote, setQuote] = useState(prefill || '')
  const [goalId, setGoal] = useState('')
  const [kind, setKind] = useState('grammar')
  const [name, setName] = useState('')
  const [theme, setTheme] = useState('general')
  const [target, setTarget] = useState('')
  const action = useSubmit()
  const error = board.error || sessions.error || detail.error
  if (error) return <p role="alert" className="error">{error}</p>
  if (!sessions.data || !board.data) return <p>正在读取…</p>
  if (!sessions.data.sessions.length) return <p>先导入自己的英文转录，或从录音页导出核对过的片段。</p>
  const existing = board.data.goals.find(g => g.id === goalId)
  const isChunk = (existing?.kind ?? kind) === 'chunk'
  return <section className="panel"><h2>从原话添加证据</h2>
    <form onSubmit={e => {
      e.preventDefault()
      const fields = Object.fromEntries(new FormData(e.currentTarget))
      void action.run(async () => {
        const saved = await request<{ goal_id: string }>(base + '/evidence', {
          ...fields, session_id: id, quote, kind, goal_id: goalId, reviewed: true,
          target: isChunk && !String(fields.target || '').trim() ? quote : fields.target,
        })
        go({ kind: 'detail', id: saved.goal_id })
      })
    }}>
      <label>原始会话<select value={id} onChange={e => { select(e.target.value); setQuote(''); setTarget(''); setGoal('')
        setKind('grammar'); setTheme('general'); setName('') }}>
        {sessions.data.sessions.map(s => <option key={s.id} value={s.id}>{format(s.created_at)} · {s.excerpt.slice(0, 55)}</option>)}
      </select></label>
      {detail.data && <blockquote lang="en">{detail.data.session.transcript}</blockquote>}
      {board.data.aiAvailable && id && detail.data && <Suggestion key={id} id={id} apply={candidate => {
        setQuote(candidate.quote); setKind(candidate.kind); setGoal(''); setName(candidate.name)
        setTheme(candidate.theme); setTarget(candidate.target)
      }} />}
      <label>原句（逐字摘录）<textarea required maxLength={320} rows={2} lang="en" value={quote}
        onChange={e => setQuote(e.target.value)} /></label>
      {id && <Clip sessionId={id} quote={quote} />}
      <label>归入目标<select value={goalId} onChange={e => setGoal(e.target.value)}>
        <option value="">新建训练目标</option>
        {board.data.goals.filter(g => g.status !== 'ready').map(g =>
          <option key={g.id} value={g.id}>{kinds[g.kind]} · {g.name}</option>)}
      </select></label>
      {!existing && <>
        <label>类型<select value={kind} onChange={e => setKind(e.target.value)}>
          {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        {kind !== 'simple_past' && <>
          <label>目标名称<input type="text" name="name" value={name} onChange={e => setName(e.target.value)} required maxLength={100} placeholder="例如：描述成功频率" /></label>
          <label>练习与复测情境<select name="theme" value={theme} onChange={e => setTheme(e.target.value)}>
            {Object.entries(themes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <p className="muted">同一类型、同名目标会沿用原有情境，积累跨会话证据。</p>
        </>}
      </>}
      <label>{isChunk ? '想练的语块（原句已合适可留空）' : '最小改法'}
        <textarea name="target" value={target} onChange={e => setTarget(e.target.value)} lang="en" required={!isChunk} maxLength={320} rows={2} /></label>
      {action.notice}
      <button className="primary" disabled={!detail.data || action.busy}>已核对，加入训练</button>
    </form>
  </section>
}

function Focus({ id, go }: { id: string; go: Go }) {
  const { data, error } = useRead<Detail>(base + '/goals/' + id)
  const action = useSubmit()
  if (!data) return <p>{error || '正在读取目标…'}</p>
  const { goal, evidence, history, active } = data
  const observed = history.filter(h => h.outcome !== 'not_observed')
  const independent = observed.filter(h => h.outcome === 'independent')
  return <>
    <section className="panel">
      <p className="step">{kinds[goal.kind]} / 当前目标</p><h2>{goal.name}</h2>
      <blockquote lang="en">{evidence[0].target}</blockquote>
      <Clip sessionId={evidence[0].session_id} quote={evidence[0].quote} />
      {!active ? <>
        <p>{data.practice}</p><p className="muted">围绕这个情境说 60–90 秒，尝试自然地用上目标表达。</p>
        <button className="primary" disabled={action.busy} onClick={() => void action.run(async () => {
          await request(base + '/goals/' + id + '/practice', {})
          go({ kind: 'list' })
        })}>已练习，安排无提示复测</button>
      </> : active.submitted_at ? <button className="primary" onClick={() => go({ kind: 'retest', id: active.id })}>继续自评</button>
        : <p className="notice">复测时间：{format(active.due_at)}</p>}
      {action.notice}
    </section>
    <section className="panel"><h2>复测记录</h2>
      <p>独立使用正确 {independent.length} / {observed.length} 次可判断复测。未观察到 {history.length - observed.length} 次，不计入分母。</p>
      {history.map((h, i) => <p key={i}><small>{format(h.submitted_at)} · {h.source === 'v1' ? '单项训练' : '目标训练'}</small> {outcomes[h.outcome]}</p>)}
      <details><summary>全部证据 · {evidence.length} 条</summary>
        {evidence.map(e => <div key={e.id}><small>{format(e.created_at)}</small>
          <blockquote lang="en">{e.quote}{e.quote !== e.target && <><br />→ {e.target}</>}</blockquote>
          <Clip sessionId={e.session_id} quote={e.quote} />
        </div>)}
      </details>
    </section>
  </>
}

function Blind({ id, go }: { id: string; go: Go }) {
  const url = base + '/attempts/' + id
  const loaded = useRead<Retest>(url)
  const [submitted, setSubmitted] = useState<Retest>()
  const action = useSubmit()
  const data = submitted ?? loaded.data
  if (!data) return <p>{loaded.error || '正在读取复测题…'}</p>
  return <section className="panel"><p className="step">无提示复测</p><h2>换个话题，说 60–90 秒</h2>
    <blockquote>{data.prompt}</blockquote>
    {!data.response ? <form onSubmit={e => {
      e.preventDefault()
      const response = new FormData(e.currentTarget).get('response')
      void action.run(async () => {
        await request(url + '/response', { response })
        setSubmitted(await request<Retest>(url))
      })
    }}>
      <label>这次你说了什么？<textarea lang="en" rows={6} name="response" maxLength={12000} required /></label>
      <button className="primary" disabled={action.busy}>提交原始回答</button>
    </form> : <>
      <p>本次回答</p><blockquote lang="en">{data.response}</blockquote>
      <p>训练目标：{data.name}</p><blockquote lang="en">{data.target}</blockquote>
      <p className="muted">如果用了另一种正确说法，但没有用到目标表达，选「未观察到」，不算错。</p>
      {data.outcome ? <p>{outcomes[data.outcome]}</p> : <form onSubmit={e => {
        e.preventDefault()
        const outcome = new FormData(e.currentTarget).get('outcome')
        void action.run(async () => {
          await request(url + '/outcome', { outcome })
          go({ kind: 'list' })
        })
      }}>
        <fieldset><legend>这次结果</legend>
          {Object.entries(outcomes).map(([key, label]) => <label className="check" key={key}>
            <input type="radio" name="outcome" value={key} required />{label}</label>)}
        </fieldset>
        <button className="primary" disabled={action.busy}>保存自评</button>
      </form>}
    </>}
    {action.notice}
  </section>
}

function List({ go }: { go: Go }) {
  const { data, error } = useRead<Board>(base + '/goals')
  if (!data) return <p>{error || '正在读取目标…'}</p>
  const queue = data.goals.filter(g => g.status === 'ready' || g.status === 'submitted')
  const available = data.goals.filter(g => g.status === 'practice' || g.status === 'waiting')
  const focus = available.find(g => g.status === 'practice')
  return <>
    <section className="panel"><p className="step">跨会话训练</p>
      <h2>{queue.length ? '先复测，再看笔记' : '今天只练一个目标'}</h2>
      {queue.map(g => <p key={g.id}><button className="primary" onClick={() => go({ kind: 'retest', id: g.attempt_id! })}>
        {g.status === 'ready' ? '开始无提示复测' : '继续自评'}</button> <small>{format(g.due_at!)}</small></p>)}
      {!queue.length && focus && <p>推荐：<button className="link" onClick={() => go({ kind: 'detail', id: focus.id })}>{focus.name}</button></p>}
      <p className="muted">从多次对话里积累例子，练习后 {data.delayHours} 小时换题复测。已有的单项练习仍在原记录完成。</p>
      <button className="secondary" onClick={() => go({ kind: 'create' })}>从会话添加证据</button>
    </section>
    {available.length > 0 && <section className="panel"><h2>训练目标</h2>
      <ul className="history">{available.map(g => <li key={g.id}>
        <button className="history-button" onClick={() => go({ kind: 'detail', id: g.id })}>
          <span>{g.name}<small>{kinds[g.kind]} · {g.session_count} 次会话 · {g.evidence_count} 条证据</small></span>
          <span className="tag">{g.due_at ? format(g.due_at) + ' 复测' : '查看与练习'}</span>
        </button>
      </li>)}</ul>
    </section>}
  </>
}

export default function Training({ sessionId, initialSessionId, quote }: { sessionId?: string; initialSessionId?: string; quote?: string }) {
  const source = sessionId || initialSessionId
  const [view, set] = useState<View>(source ? { kind: 'create', sessionId: source, quote } : { kind: 'list' })
  const go: Go = next => { set(next); window.scrollTo(0, 0) }
  return <div className="training-page">
    {view.kind !== 'list' && <button className="link back" onClick={() => go({ kind: 'list' })}>← 返回目标列表</button>}
    {view.kind === 'list' ? <List go={go} /> : view.kind === 'create' ? <Create go={go} sessionId={view.sessionId} quote={view.quote} />
      : view.kind === 'detail' ? <Focus id={view.id} go={go} /> : <Blind id={view.id} go={go} />}
  </div>
}
