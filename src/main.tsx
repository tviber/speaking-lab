import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import Training from './Training.tsx'
import Recordings from './Recordings.tsx'

type Status = 'imported' | 'practice' | 'waiting' | 'ready' | 'submitted' | 'completed'
type Outcome = 'independent' | 'prompted' | 'incorrect' | 'not_observed'
type Evidence = { quote: string; correction: string }
type Assessment = { status: 'issue'; evidence: Evidence } | { status: 'no_issue' | 'insufficient' }
type Suggestion = { result: Assessment; model: string; rubric: string }
type Summary = { id: string; excerpt: string; status: Status; created_at: string; due_at: string | null; outcome: Outcome | null }
type Detail = {
  session: { id: string; transcript: string }
  training: string
  assessment: Suggestion | null
  card: (Evidence & { practiced_at: string | null; due_at: string | null; submitted_at: string | null; outcome: Outcome | null }) | null
}
type RetestData = { prompt: string; response: string | null; outcome: Outcome | null }
type Config = { aiAvailable: boolean; delayHours: number }
type View = { kind: 'home' } | { kind: 'recordings' } | { kind: 'training'; sessionId?: string } | { kind: 'detail' | 'retest'; id: string }

const labels: Record<Status, string> = {
  imported: '待标记', practice: '待练习', waiting: '等待复测', ready: '可复测',
  submitted: '待自评', completed: '已复测',
}
const outcomeLabels: Record<Outcome, string> = {
  independent: '独立答对', prompted: '提示后答对', incorrect: '尝试了，但仍有错误',
  not_observed: '没出现能够判断的例子',
}
const timeLabel = (value: string) => new Date(value).toLocaleString('zh-CN', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
})
const sessionPath = (id: string) => `/api/sessions/${encodeURIComponent(id)}`

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options)
  if (response.status === 204) return undefined as T
  const body = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(body.error || '请求失败，请重试。')
  return body
}

const post = <T,>(path: string, payload: unknown) => api<T>(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
})

function useLoad<T>(path: string) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api<T>(path, { signal: controller.signal }).then(setData).catch((cause: Error) => {
      if (!controller.signal.aborted) setError(cause.message)
    })
    return () => controller.abort()
  }, [path, retry])
  return { data, error, reload: () => { setError(''); setRetry((n) => n + 1) } }
}

function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (task: () => Promise<void>) => {
    if (busy) return
    setError('')
    setBusy(true)
    try { await task() } catch (cause) {
      setError(cause instanceof Error ? cause.message : '操作失败，请重试。')
    } finally { setBusy(false) }
  }
  return { busy, error, run }
}

function Panel({ step, title, children }: { step: string; title: string; children: ReactNode }) {
  return <section className="panel"><p className="step">{step}</p><h2>{title}</h2>{children}</section>
}
function ErrorNotice({ text, retry }: { text: string; retry?: () => void }) {
  return text ? <div className="error" role="alert">{text} {retry && <button className="link" onClick={retry}>重试</button>}</div> : null
}
function Wait({ error, retry }: { error: string; retry: () => void }) {
  return error ? <ErrorNotice text={error} retry={retry} /> : <p role="status">正在读取本地记录…</p>
}

function Home({ open, train }: { open: (id: string, retest?: boolean, duplicate?: boolean) => void; train: (id: string) => void }) {
  const [transcript, setTranscript] = useState('')
  const activity = useLoad<{ sessions: Summary[] }>('/api/sessions')
  const action = useAction()
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void action.run(async () => {
      const saved = await post<{ session: { id: string }; duplicate: boolean }>('/api/sessions', { transcript })
      if (saved.duplicate) open(saved.session.id, false, true)
      else train(saved.session.id)
    })
  }
  return <>
    <header className="intro"><p className="step">本地口语训练 / 01</p><h1>说过，再说一遍。</h1>
      <p>从一次对话找出一个弱点，练一次，换一个话题再试一次。</p></header>
    <Panel step="01 / 导入" title="粘贴你说的话">
      <form onSubmit={submit}>
        <label className="sr-only" htmlFor="transcript">英语口语转录</label>
        <p id="import-tip" className="muted">只贴你的英文，不要贴对话方回复或改过的版本。没有原音，本工具不会评价发音和语速。</p>
        <textarea id="transcript" aria-describedby="import-tip" lang="en" rows={7} required maxLength={12000}
          value={transcript} placeholder="Yesterday I go to the tennis court…" onChange={(e) => setTranscript(e.target.value)} />
        <ErrorNotice text={action.error} />
        <button className="primary" disabled={action.busy || !transcript.trim()}>{action.busy ? '保存中…' : '导入转录'}</button>
      </form>
    </Panel>
    <Panel step="训练记录" title="从上次继续">
      {!activity.data && <Wait error={activity.error} retry={activity.reload} />}
      {activity.data && !activity.data.sessions.length && <p className="muted">还没有记录。导入一小段英文即可开始。</p>}
      {activity.data && <ul className="history">{activity.data.sessions.map((session) =>
        <li key={session.id}><button className="history-button" onClick={() => open(session.id, ['ready', 'submitted', 'completed'].includes(session.status))}>
          <span><span className="excerpt" lang="en">{session.excerpt}</span><small>{timeLabel(session.created_at)}</small></span>
          <span className="tag">{session.outcome ? outcomeLabels[session.outcome] : labels[session.status]}</span>
        </button>{['ready', 'submitted', 'completed'].includes(session.status) &&
          <button className="link record-link" onClick={() => open(session.id)}>原记录及删除选项</button>}</li>,
      )}</ul>}
    </Panel>
  </>
}

function SessionView({ id, duplicate, config, goHome, goRetest, goTrain }: {
  id: string; duplicate: boolean; config?: Config; goHome: () => void; goRetest: () => void; goTrain: () => void
}) {
  const endpoint = sessionPath(id)
  const loaded = useLoad<Detail>(endpoint)
  const action = useAction()
  const [edited, setEdited] = useState<Partial<Evidence>>({})
  const [suggestion, setSuggestion] = useState<Suggestion>()
  const [consent, setConsent] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  if (!loaded.data) return <Wait error={loaded.error} retry={loaded.reload} />
  const detail = loaded.data
  const assessment = suggestion ?? detail.assessment
  const evidence = assessment?.result.status === 'issue' ? assessment.result.evidence : undefined
  const quote = edited.quote ?? evidence?.quote ?? ''
  const correction = edited.correction ?? evidence?.correction ?? ''
  const save = (event: FormEvent) => {
    event.preventDefault()
    void action.run(async () => {
      await post(endpoint + '/card', { quote, correction })
      loaded.reload()
    })
  }
  return <>
    <p className="step">原记录 / 单项过去时</p>
    <button className="secondary" onClick={goTrain}>在专项练习中标注此转录</button>
    {duplicate && <p className="notice" role="status">检测到相同的转录，已打开原记录，没有新增计数。</p>}
    <ErrorNotice text={loaded.error || action.error} retry={loaded.error ? loaded.reload : undefined} />
    {!detail.card ? <Panel step="02 / 找一个问题" title="核对原句和改法">
      <details open><summary>已导入的原文</summary><blockquote lang="en">{detail.session.transcript}</blockquote></details>
      {config?.aiAvailable ? <div className="analyze">
        <label className="check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          我同意将这段转录发给 OpenAI 做可选分析</label>
        <button className="secondary" disabled={!consent || action.busy || Boolean(assessment)} onClick={() => {
          void action.run(async () => { setSuggestion(await post<Suggestion>(endpoint + '/analyze', { consent })); setEdited({}) })
        }}>建议一个错误</button>
      </div> : <p className="muted">当前可手动核对。不必给每段对话硬找错误。</p>}
      {assessment && <p className="notice" role="status">{assessment.result.status === 'issue'
        ? '这是候选，不是判定。确认原句和改法后再保存。'
        : assessment.result.status === 'no_issue' ? '没有发现明确的一般过去时错误。' : '这段转录不足以判断。'}</p>}
      <form onSubmit={save}>
        <label htmlFor="quote">原句（请逐字复制）</label>
        <textarea id="quote" lang="en" rows={2} maxLength={320} required value={quote}
          onChange={(e) => setEdited({ ...edited, quote: e.target.value })} />
        <label htmlFor="correction">最小改法</label>
        <textarea id="correction" lang="en" rows={2} maxLength={320} required value={correction}
          onChange={(e) => setEdited({ ...edited, correction: e.target.value })} />
        <button className="primary" disabled={action.busy || !quote.trim() || !correction.trim()}>确认并进入练习</button>
      </form>
    </Panel> : <Panel step="03 / 练一次" title="把这句话用进新情境">
      <div className="comparison"><p><span>原句</span><br /><span lang="en">{detail.card.quote}</span></p>
        <p><span>改法</span><br /><strong lang="en">{detail.card.correction}</strong></p></div>
      <blockquote lang="en">{detail.training}</blockquote>
      <p className="muted">用英语说 60–90 秒。说完再标记完成，之后用另一道题无提示复测。</p>
      {detail.card.due_at ? <>
        <p className="notice">复测时间：{timeLabel(detail.card.due_at)}</p>
        {new Date(detail.card.due_at).getTime() <= Date.now()
          ? <button className="primary" onClick={goRetest}>打开无提示复测</button>
          : <button className="secondary" onClick={goHome}>返回记录</button>}
      </> : <button className="primary" disabled={action.busy} onClick={() => {
        void action.run(async () => { await post(endpoint + '/practice', {}); loaded.reload() })
      }}>已练习，安排复测</button>}
    </Panel>}
    <section className="remove">
      {confirmDelete ? <>
        <span>删除这段原文、练习和复测？如果这是对应录音的最后一个转录快照，也会删除原音。</span>
        <button className="link danger" disabled={action.busy} onClick={() => {
          void action.run(async () => { await api(endpoint, { method: 'DELETE' }); goHome() })
        }}>确认删除</button><button className="link" onClick={() => setConfirmDelete(false)}>取消</button>
      </> : <button className="link muted" onClick={() => setConfirmDelete(true)}>删除此记录</button>}
    </section>
  </>
}

function Retest({ id, goHome }: { id: string; goHome: () => void }) {
  const endpoint = sessionPath(id)
  const loaded = useLoad<RetestData>(endpoint + '/retest')
  const action = useAction()
  const [answer, setAnswer] = useState('')
  const [saved, setSaved] = useState<{ response: string; outcome: Outcome | null }>()
  const [outcome, selectOutcome] = useState<Outcome>()
  if (!loaded.data) return <Wait error={loaded.error} retry={loaded.reload} />
  const data = { ...loaded.data, ...saved }
  return <Panel step="04 / 无提示复测" title="换个话题，再说一次">
    <blockquote lang="en">{data.prompt}</blockquote>
    {!data.response ? <form onSubmit={(event) => {
      event.preventDefault()
      void action.run(async () => { setSaved(await post(endpoint + '/retest', { response: answer })) })
    }}>
      <p className="muted">别翻看之前的改法。先说 60–90 秒，再粘贴你的原始口述转录。</p>
      <label htmlFor="answer">这次你说了什么？</label>
      <textarea id="answer" lang="en" rows={6} required maxLength={12000} value={answer}
        onChange={(event) => setAnswer(event.target.value)} />
      <ErrorNotice text={action.error} />
      <button className="primary" disabled={action.busy || !answer.trim()}>保存这次回答</button>
    </form> : <>
      <details><summary>查看本次回答</summary><blockquote lang="en">{data.response}</blockquote></details>
      {data.outcome ? <>
        <p className="notice" role="status">已记录：{outcomeLabels[data.outcome]}。这是一次自评，不换算成总分。</p>
        <button className="secondary" onClick={goHome}>返回记录</button>
      </> : <form onSubmit={(event) => {
        event.preventDefault()
        void action.run(async () => { setSaved(await post(endpoint + '/outcome', { outcome })) })
      }}>
        <fieldset><legend>复盘：这次讲述过去的事时，表现如何？</legend>
          {(Object.entries(outcomeLabels) as [Outcome, string][]).map(([key, label]) =>
            <label className="check" key={key}><input type="radio" name="outcome" value={key}
              checked={outcome === key} onChange={() => selectOutcome(key)} />{label}</label>)}
        </fieldset>
        <ErrorNotice text={action.error} />
        <button className="primary" disabled={action.busy || !outcome}>保存复测结果</button>
      </form>}
    </>}
  </Panel>
}

function App() {
  const [view, setView] = useState<View>({ kind: 'home' })
  const [duplicate, setDuplicate] = useState(false)
  const { data: config } = useLoad<Config>('/api/config')
  const home = () => setView({ kind: 'home' })
  const open = (id: string, retest = false, repeated = false) => {
    setDuplicate(repeated)
    setView({ kind: retest ? 'retest' : 'detail', id })
  }
  const change = (next: () => void) => { next(); window.scrollTo(0, 0) }
  const train = (sessionId?: string) => change(() => setView({ kind: 'training', sessionId }))
  return <main>
    <nav aria-label="站点导航"><button className="brand link" onClick={() => change(home)}>Speaking Lab</button>
      <span className="version">本地口语训练</span></nav>
    <div className="app-sections" role="group" aria-label="模块">
      <button className="secondary" aria-pressed={['home', 'detail', 'retest'].includes(view.kind)} onClick={() => change(home)}>文本与旧记录</button>
      <button className="secondary" aria-pressed={view.kind === 'training'} onClick={() => train()}>专项练习</button>
      <button className="secondary" aria-pressed={view.kind === 'recordings'} onClick={() => change(() => setView({ kind: 'recordings' }))}>录音回放</button>
    </div>
    {view.kind === 'home' ? <Home open={(...args) => change(() => open(...args))} train={train} />
      : view.kind === 'training' ? <Training key={view.sessionId ?? 'training'} sessionId={view.sessionId} />
      : view.kind === 'recordings' ? <Recordings onTrain={train} />
      : <><button className="link back" onClick={() => change(home)}>← 返回记录</button>
        {view.kind === 'detail'
          ? <SessionView key={view.id} id={view.id} duplicate={duplicate} config={config} goHome={() => change(home)}
            goRetest={() => change(() => open(view.id, true))} goTrain={() => train(view.id)} />
          : <Retest key={view.id} id={view.id} goHome={() => change(home)} />}</>}
    <footer>录音和训练记录保存在运行此服务的电脑上。可选 AI 建议只有经你明确同意才发送转录。</footer>
  </main>
}

createRoot(document.getElementById('root')!).render(<App />)
