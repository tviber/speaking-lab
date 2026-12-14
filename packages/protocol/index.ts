export type Page<T> = { items: T[]; next: string | null }
export type Speaker = 'user' | 'assistant' | 'unknown'
export type Capture = 'headset' | 'duplex' | 'unknown'
export type Task = 'narrative-60s-v1' | 'explanation-60s-v1'
export type Interval = { startMs: number; endMs: number }
export type Word = Interval & { text: string }
export type Span = Word & { speaker: Speaker; overlap: boolean; words?: Word[] }
export type Segment = Span & { id: string }
export type Metric = {
  version: string; thresholdMs: number; words: number; turnMs: number; coverage: number;
  alignedWords: number; wpm: number | null; pausesPer100: number | null; pauses: Interval[];
  reason: 'invalid' | 'unknown' | 'coverage' | 'short' | 'unaligned' | null
}
export type Recording = {
  id: string; name: string; createdAt: string; capture: Capture; task: Task | null; sha256: string;
  durationMs: number | null; status: 'queued' | 'processing' | 'ready' | 'failed'; error: string | null;
  transcriptId: string | null; metric: Metric | null
}
export type Transcript = {
  id: string; engine: string; model: string; version: string; revision: number; createdAt: string; metric: Metric | null
}
export type RecordingDetail = Recording & { transcripts: Transcript[] }
export type Sidecar = { sha256: string; engine: string; model: string; version: string; spans: Span[] }
export type GoalKind = 'grammar' | 'collocation' | 'chunk'
export type Theme = 'past' | 'frequency' | 'motion' | 'ability' | 'general'
export type Outcome = 'independent' | 'prompted' | 'incorrect' | 'not_observed'
export type Source = { type: 'text'; id: string } | { type: 'segment'; id: string; transcriptId: string }
export type TextSample = { id: string; text: string; createdAt: string }
export type Evidence = {
  id: string; source: Source | null; recordingId: string | null; startMs: number | null; endMs: number | null;
  quote: string; target: string; createdAt: string
}
export type Goal = {
  id: string; name?: string; kind?: GoalKind; theme?: Theme;
  status: 'practice' | 'waiting' | 'ready' | 'submitted'; dueAt: string | null; attemptId: string | null;
  evidenceCount?: number; sessionCount?: number
}
export type Attempt = {
  id: string; dueAt: string; prompt: string; response: string | null; outcome: Outcome | null;
  target?: string; quote?: string
}
export type GoalDetail = { goal: Goal; evidence: Evidence[]; practice: string; history: Attempt[]; summary: { observed: number; independent: number; total: number } }
export type Candidate = { quote: string; target: string; name: string; kind: GoalKind; theme: Theme }
