import { useEffect, useRef, useState } from 'react'
import type { FluencySample, FluencySpan } from '../server/fluency.ts'
import Fluency from './Fluency.tsx'
import './Recordings.css'

const endpoint = '/api/recordings'
const states = {
  manual: '可手动标注', queued: '排队中', processing: '转录中', ready: '已转录', failed: '转录失败',
}
type Summary = FluencySample & { status: keyof typeof states; durationMs: number }
type Detail = Omit<Summary, 'report'> & { revision: number; raw: FluencySpan[] | null; spans: FluencySpan[] }
type Library = { recordings: Summary[]; asr: boolean; maxBytes: number; maxDurationMs: number }
const timestamp = (value: string) => new Date(value).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
const pending = (item?: Pick<Summary, 'status'>) => item?.status === 'queued' || item?.status === 'processing'
const label = (value: string | null) => value === 'narrative-60s-v1' ? '叙事短答' : value === 'explanation-60s-v1' ? '解释短答' : '自由聊天'
const message = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试。'
async function api<T>(path = '', init?: RequestInit): Promise<T> {
  const res = await fetch(endpoint + path, init)
  if (res.status === 204) return undefined as T
  const body = await res.json()
  if (!res.ok) throw new Error(body.error || '录音服务暂不可用。')
  return body
}

export default function Recordings({ onTrain }: { onTrain: (sessionId: string) => void }) {
  const [library, setLibrary] = useState<Library>()
  const [selected, setSelected] = useState<Detail>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [protocol, setProtocol] = useState('')
  const [single, setSingle] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  async function run(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('')
    try { await work() } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  async function load(id?: string) {
    const [list, item] = await Promise.all([api<Library>(), id ? api<Detail>('/' + id) : undefined])
    setLibrary(list); setSelected(item)
  }
  const waiting = pending(selected) ? selected?.id : undefined
  useEffect(() => {
    if (library && !waiting) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const opts = { signal: controller.signal }
        const [list, item] = await Promise.all([api<Library>('', opts), waiting ? api<Detail>('/' + waiting, opts) : undefined])
        if (!controller.signal.aborted) { setLibrary(list); setSelected(item) }
      } catch (e) { if (!controller.signal.aborted) setError(message(e)) }
    }, waiting ? 2000 : 0)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [library, waiting])

  const refresh = () => void run(() => load(selected?.id))
  return <div className="rec">
    {error && <p className="error" role="alert">{error} <button className="link" onClick={refresh}>重新读取</button></p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {selected && library ? <>
      <button className="link" disabled={busy} onClick={() => void run(() => load())}>← 全部录音</button>
      <section className="panel">
        <p className="step">{label(selected.protocol)} · {selected.capture === 'headset' ? '只录本人' : '外放对话'} · {states[selected.status]}</p>
        <h2>{timestamp(selected.createdAt)} · {(selected.durationMs / 1000).toFixed(1)} 秒</h2>
        {pending(selected) && <p role="status">正在本机排队或转录，可离开此页，任务会在服务运行时继续。</p>}
        {selected.status === 'failed' && <p className="error">本地转录失败或未识别出发言。请核对 Cohere GGUF 文件和本地转录程序，也可以导入端侧结果或手动校对。</p>}
        {library.asr && ['failed', 'manual'].includes(selected.status) &&
          <button className="secondary" disabled={busy} onClick={() => void run(async () => {
            await api('/' + selected.id + '/retry', { method: 'POST' })
            await load(selected.id)
          })}>本地转录（保留已存校对）</button>}
        {!selected.raw && !pending(selected) && <details>
          <summary>导入设备上的逐字转录</summary>
          <p className="muted">选择与本录音配对的 JSON。已保存的人工校对会保留；请先保存未提交的编辑。</p>
          <form onSubmit={event => {
            event.preventDefault()
            const file = new FormData(event.currentTarget).get('transcript')
            if (!(file instanceof File)) return
            void run(async () => {
              if (file.size > 4 * 1024 * 1024) throw new Error('转录结果过大。')
              await api('/' + selected.id + '/recognized', {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: file,
              })
              await load(selected.id)
              setNotice('已导入逐字转录，没有覆盖已保存的人工校对。')
            })
          }}>
            <label>设备转录 JSON<input type="file" name="transcript" accept=".json,application/json" required /></label>
            <button className="secondary" disabled={busy}>导入逐字转录</button>
          </form>
        </details>}
        <Editor key={selected.id + ':' + selected.revision + ':' + selected.status} item={selected} samples={library.recordings}
          onTrain={onTrain} onSave={() => load(selected.id)} />
      </section>
      <button className="link danger" disabled={busy} onClick={() => {
        if (confirm('删除原音、转录、所有关联的训练会话和复测？此操作不可撤销。')) void run(async () => {
          await api('/' + selected.id, { method: 'DELETE' })
          await load()
        })
      }}>删除这段录音和关联记录</button>
    </> : <>
      <section className="panel">
        <p className="step">录音 / 导入</p><h2>从原音里找一句话</h2>
        <p className="muted">支持 WAV、M4A、MP3、FLAC、Ogg、WebM。{library && <>{Math.round(library.maxBytes / 1048576)} MiB、{library.maxDurationMs / 60000} 分钟以内。{library.asr ? '导入后在本机自动转录。' : '未配置本地语音模型，仍可听录音、手动标记或导入设备逐字转录。'}</>}</p>
        <form onSubmit={event => {
          event.preventDefault()
          const file = input.current?.files?.[0]
          if (!file) return
          void run(async () => {
            const params = new URLSearchParams()
            if (single) params.set('single', '1')
            if (protocol) params.set('protocol', protocol)
            const saved = await api<{id: string; duplicate: boolean}>('?' + params, {
              method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' },
            })
            await load(saved.id)
            if (saved.duplicate) setNotice('相同文件已经导入，沿用原来的录音模式和标记。')
          })
        }}>
          <label>选择录音<input type="file" ref={input} accept="audio/*,.m4a,.webm,.flac" required /></label>
          <label>录音任务<select value={protocol} onChange={e => setProtocol(e.target.value)}>
            <option value="">自由聊天，不计入趋势</option>
            <option value="narrative-60s-v1">60 秒短答 · 讲述经历</option>
            <option value="explanation-60s-v1">60 秒短答 · 解释过程</option>
          </select></label>
          <label className="check"><input type="checkbox" checked={single} onChange={e => setSingle(e.target.checked)} />
            确认只录到我自己（如戴耳机）。外放对话不要勾选，需逐段确认说话人。</label>
          <button className="primary" disabled={busy || !library}>{busy ? '请稍候…' : '导入录音'}</button>
        </form>
      </section>
      <section className="panel">
        <div className="rec-row"><h2>本地录音</h2><button className="link" onClick={refresh} disabled={busy}>刷新</button></div>
        {!library ? <p>正在读取…</p> : !library.recordings.length ? <p className="muted">尚未导入录音。</p> :
          <ul className="history">{library.recordings.map(item => <li key={item.id}>
            <button className="history-button" disabled={busy} onClick={() => void run(() => load(item.id))}>
              <span>{label(item.protocol)} · {(item.durationMs / 1000).toFixed(1)} 秒<small>{timestamp(item.createdAt)}</small></span>
              <span className="tag">{states[item.status]}</span>
            </button>
          </li>)}</ul>}
      </section>
    </>}
  </div>
}

function Editor({ item, samples, onSave, onTrain }: {
  item: Detail; samples: Summary[]; onSave: () => Promise<void>; onTrain: (sessionId: string) => void
}) {
  const [spans, setSpans] = useState(item.spans)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const player = useRef<HTMLAudioElement>(null)
  const stop = useRef<number | null>(null)
  const path = '/' + item.id
  const dirty = spans !== item.spans
  function play(startMs: number, endMs: number) {
    const audio = player.current
    if (!audio) return
    setError('')
    stop.current = endMs / 1000
    audio.currentTime = startMs / 1000
    void audio.play().catch(() => setError('无法播放，请重新加载录音。'))
  }
  function patch(i: number, change: Partial<FluencySpan>) {
    setSpans(old => old.map((span, index) => index === i ? { ...span, ...change } : span))
  }
  async function save(index?: number, training = false) {
    setBusy(true); setError('')
    try {
      if (training) {
        const params = new URLSearchParams({ revision: String(item.revision) })
        if (index !== undefined) params.set('span', String(index))
        const result = await api<{sessionId: string}>(path + '/session?' + params, { method: 'POST' })
        onTrain(result.sessionId)
      } else {
        await api(path + '/spans', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision: item.revision, spans: spans.map(({ words, ...span }) => span) }),
        })
        await onSave()
      }
    } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  return <>
    <audio ref={player} controls preload="metadata" src={endpoint + path + '/audio'}
      onTimeUpdate={e => { if (stop.current !== null && e.currentTarget.currentTime >= stop.current) {
        stop.current = null; e.currentTarget.pause()
      } }} onPause={() => { stop.current = null }} />
    {item.raw && <details><summary>原始机器转录 · {item.raw.length} 段</summary>
      <p className="muted">{item.analysisVersion} · 修改校对稿不会改写原文。</p>
      {item.raw.map((s, i) => <p key={i}><button type="button" className="link" onClick={() => play(s.startMs, s.endMs)}>▶ {s.startMs / 1000}s</button> {s.text}</p>)}
      <button className="secondary" onClick={() => { if (confirm('以机器稿替换当前草稿？保存校对后才会生效。')) setSpans(item.raw!) }}>按机器稿重新校对</button>
    </details>}
    {!pending(item) && <>
      <h3>校对片段</h3>
      <p className="muted">标出发言起止秒数。无法确定说话人、被插话或两人同时说话时，请如实标记。只有明确属于你的非重叠片段会进入训练。</p>
      {spans.map((s, i) => <fieldset key={i} disabled={busy}>
        <legend>片段 {i + 1}</legend>
        <div className="rec-fields">
          {(['startMs', 'endMs'] as const).map(key => <label key={key}>{key === 'startMs' ? '开始（秒）' : '结束（秒）'}
            <input type="number" step="0.001" min="0" max={item.durationMs / 1000} value={Number.isFinite(s[key]) ? s[key] / 1000 : ''}
              onChange={e => patch(i, { [key]: Math.round(e.target.valueAsNumber * 1000) })} /></label>)}
          <label>说话人<select value={s.speaker} onChange={e => patch(i, { speaker: e.target.value as FluencySpan['speaker'] })}>
            <option value="unknown">不确定</option><option value="user">本人</option><option value="assistant">对方</option>
          </select></label>
        </div>
        <label className="check"><input type="checkbox" checked={!!s.overlap} onChange={e => patch(i, { overlap: e.target.checked })} />重叠 / 疑似被打断</label>
        <textarea lang="en" aria-label={'片段 ' + (i + 1) + ' 转录'} rows={2} value={s.text} maxLength={12000} onChange={e => patch(i, { text: e.target.value })} />
        <div className="rec-row"><button type="button" className="link" disabled={!(s.startMs >= 0 && s.startMs < s.endMs && s.endMs <= item.durationMs)} onClick={() => play(s.startMs, s.endMs)}>▶ 回听</button>
          {s.speaker === 'user' && !s.overlap && <button className="link" disabled={dirty} onClick={() => void save(i, true)}>只练这段</button>}
          <button className="link danger" onClick={() => setSpans(spans.filter((_, index) => index !== i))}>移除片段</button></div>
      </fieldset>)}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="rec-row"><button className="secondary" disabled={busy} onClick={() => {
        const startMs = Math.min(item.durationMs - 1, Math.round((player.current?.currentTime ?? 0) * 1000))
        setSpans([...spans, { startMs, endMs: Math.min(startMs + 10000, item.durationMs),
          speaker: item.capture === 'headset' ? 'user' : 'unknown', text: '' }])
      }}>从播放位置添加片段</button>
        <button className="primary" disabled={busy || !dirty} onClick={() => void save()}>保存校对</button></div>
      {dirty && <p className="muted" role="status">有未保存的改动。请保存后再训练或切换页面，指标基于已保存的版本。</p>}
      {item.spans.some(s => s.speaker === 'user' && !s.overlap) &&
        <button className="primary" disabled={busy || dirty} onClick={() => void save(undefined, true)}>用本人发言开始专项练习</button>}
      <Fluency spans={item.spans} samples={samples} selectedId={item.id} onPlay={play} />
    </>}
  </>
}
