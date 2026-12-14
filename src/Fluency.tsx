import { analyzeFluency, comparableTrend, fluencyPolicy } from '../server/fluency.ts'
import type { FluencySample, FluencySpan } from '../server/fluency.ts'

const reasons = {
  invalid: '时间标记有误，请先核对片段。',
  unknown: '请先确认哪些片段是你自己的英文。重叠和未知片段不计。',
  coverage: '能可靠归属的时长不足 80%，请先复核说话人、重叠片段和转录。',
  short: '样本不足。请保留至少 20 词、10 秒的本人发言。',
  unaligned: '缺少完整对齐的词时间戳。语速按片段估算，不推断停顿次数。',
}
const display = (value: number | null) => value == null ? '—' : value.toFixed(1)
export default function Fluency({ spans, onPlay, samples = [], selectedId }: {
  spans: readonly FluencySpan[]
  onPlay: (startMs: number, endMs: number) => void
  samples?: readonly FluencySample[]
  selectedId?: string
}) {
  const result = analyzeFluency(spans)
  const trend = selectedId ? comparableTrend(samples, selectedId) : []
  return <section aria-label="流畅度">
    <h2>流畅度</h2>
    {result.wpm !== null && <p><b>{display(result.wpm)}</b> 词/分钟 · <b>{display(result.pausesPer100)}</b> 次长停顿/百词</p>}
    {result.reason && <p className="notice">{reasons[result.reason]}</p>}
    <p className="muted">{result.words} 词 · {(result.turnMs / 1000).toFixed(1)} 秒 · {result.turns} 个话轮 · 可用时长占比 {Math.round(result.coverage * 100)}%</p>
    {result.pauses.length > 0 && <details>
      <summary>回听 {result.pauses.length} 处可能的长停顿</summary>
      {result.pauses.map(({startMs, endMs}) => <div key={startMs}>
        <button className="link" type="button" onClick={() => onPlay(Math.max(0, startMs - 1200), endMs + 1200)}>
          ▶ {(startMs / 1000).toFixed(2)} 秒起 · 间隔 {(endMs - startMs) / 1000} 秒
        </button>
      </div>)}
    </details>}
    <details>
      <summary>计算口径 · {result.version}</summary>
      <p className="muted">只统计你的英文，计入话轮内停顿。相邻本人片段间隔达到 {fluencyPolicy.turnBreakMs / 1000} 秒视为换轮；他人、未知或重叠会截断话轮。可用占比按剔除明确对方后的候选片段时长计算。</p>
      <p className="muted">已对齐 {result.alignedWords}/{result.words} 词。同一话轮中相邻词间隔 ≥ {result.thresholdMs} 毫秒才计为长停顿。它可能是自然断句，不等于表达失误。</p>
    </details>
    {trend.length > 1 ? <details>
      <summary>同类标准短答 · {trend.length} 次</summary>
      <p className="muted">{trend[0].protocol} · {trend[0].capture} · {trend[0].analysisVersion}</p>
      <ol>{trend.map(s => <li key={s.id}>
        {new Date(s.createdAt).toLocaleDateString()} {s.id === selectedId && '（本次）'} · {display(s.report.wpm)} 词/分 · {display(s.report.pausesPer100)} 次/百词
      </li>)}</ol>
    </details> : <p className="muted">只比较相同任务、录音模式和分析版本的有效标准短答，至少两次。自由聊天不计趋势。</p>}
  </section>
}
