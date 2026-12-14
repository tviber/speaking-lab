import { createHash } from 'node:crypto'

export const RUBRIC = 'simple-past.v1'
export const MAX_TRANSCRIPT = 12_000
export const TRAINING = 'Tell me about something you did after work or school yesterday. Say what happened, what you did next, and how it ended.'
const RETESTS = [
  'Tell me about a time a plan unexpectedly changed. Say what happened, what you did next, and how it ended.',
  'Tell me about a time a small problem took longer than you expected. Say what happened, what you did next, and how it ended.',
  'Tell me about a time you helped someone with an unfamiliar task. Say what happened, what you did next, and how it ended.',
]

export const OUTCOMES = ['independent', 'prompted', 'incorrect', 'not_observed'] as const
export type Outcome = (typeof OUTCOMES)[number]
export type Evidence = { quote: string; correction: string }
export type Assessment = { status: 'issue'; evidence: Evidence } | { status: 'no_issue' | 'insufficient' }
export type Assessor = { model: string; analyze: (transcript: string) => Promise<Assessment> }

export class InputError extends Error {}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('请输入有效的数据。')
  return value as Record<string, unknown>
}

export function nonempty(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\u0000')) {
    throw new InputError(`请输入非空文本，最多 ${max} 个字符。`)
  }
  return value.trim()
}

export function ownSpeech(value: unknown): string {
  const text = nonempty(value, MAX_TRANSCRIPT).replace(/\r\n?/g, '\n')
  if (/^\s*(?:#{1,6}\s*|\*\*|__)?(?:assistant|chatgpt|ai|system|助手|助理|人工智能)(?:\*\*|__)?\s*(?:[:：]|$)/im.test(text)) {
    throw new InputError('检测到对话方的标签。请只粘贴你自己说的话，再试一次。')
  }
  return text
}

export function fingerprint(text: string): string {
  return createHash('sha256').update(text.normalize('NFC').replace(/\s+/gu, ' ').trim()).digest('hex')
}

export function checkEvidence(value: unknown, transcript: string): Evidence {
  const fields = record(value)
  const quote = nonempty(fields.quote, 320)
  const correction = nonempty(fields.correction, 320)
  if (!transcript.includes(quote)) throw new InputError('原句必须逐字出现在已导入的转录中。')
  if (quote.replace(/[^a-z']/gi, '').toLowerCase() === correction.replace(/[^a-z']/gi, '').toLowerCase()) {
    throw new InputError('改法必须改变英文用词，不能只改标点或大小写。')
  }
  return { quote, correction }
}

export function validateAssessment(value: unknown, transcript: string): Assessment {
  const fields = record(value)
  if (fields.status === 'issue') return { status: 'issue', evidence: checkEvidence(fields.evidence, transcript) }
  if (fields.status === 'no_issue' || fields.status === 'insufficient') return { status: fields.status }
  throw new InputError('无效的评测结果。')
}

export function retestPrompt(hash: string): string {
  return RETESTS[Number.parseInt(hash.slice(0, 6), 16) % RETESTS.length]!
}
