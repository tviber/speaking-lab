import { HTTPException } from 'hono/http-exception'
import type { Span, Speaker, Word } from '../../../packages/protocol/index.ts'

export function reject(message: string, status: 400 | 404 | 409 | 413 | 415 | 429 = 400): never {
  throw new HTTPException(status, { message })
}
export function object(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) reject('请检查 JSON 数据。')
  return x as Record<string, unknown>
}
export function text(x: unknown, max = 160) {
  if (typeof x !== 'string' || !x.trim() || x.length > max || x.includes('\0')) reject('请检查文字内容和长度。')
  return x.trim()
}
function interval(input: Record<string, unknown>, max: number): Word {
  const { startMs, endMs } = input
  if (typeof startMs !== 'number' || typeof endMs !== 'number' || !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) || startMs < 0 || endMs > max || startMs >= endMs) reject('时间必须是录音范围内的毫秒数。')
  return { startMs, endMs, text: text(input.text, 12_000) }
}
export function span(input: unknown, max: number, fallback: Speaker = 'unknown'): Span {
  const data = object(input)
  const speaker = data.speaker === undefined ? fallback : data.speaker
  if (speaker !== 'user' && speaker !== 'assistant' && speaker !== 'unknown') reject('请选择说话人。')
  if (data.overlap !== undefined && typeof data.overlap !== 'boolean') reject('请确认重叠状态。')
  return { ...interval(data, max), speaker, overlap: data.overlap === true }
}
export function readSpans(input: unknown, duration: number, fallback: Speaker, manual: boolean): Span[] {
  if (!Array.isArray(input) || !input.length || input.length > 3000) reject('每份转录需要 1 到 3000 个片段。')
  let totalWords = 0
  return input.map(part => {
    const item = span(part, duration, fallback)
    const { words } = object(part)
    if (words === undefined || manual) return item
    if (!Array.isArray(words) || (totalWords += words.length) > 30_000) reject('逐词时间戳格式或数量错误。')
    item.words = words.map(raw => {
      const word = interval(object(raw), item.endMs)
      if (word.startMs < item.startMs) reject('词时间戳超出了片段边界。')
      return word
    })
    return item
  })
}

export function page(cursor: string | undefined, size: string | undefined) {
  const limit = Number(size ?? 25), offset = Number(cursor ?? 0)
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
    reject('分页参数错误。')
  return { limit, offset }
}

export async function json(request: Request, limit = 64 * 1024) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') reject('请使用 JSON。', 415)
  if (!request.body) reject('缺少请求内容。')
  const decoder = new TextDecoder()
  let bytes = 0, value = ''
  for await (const chunk of request.body) {
    bytes += chunk.byteLength
    if (bytes > limit) reject('请求过大。', 413)
    value += decoder.decode(chunk, { stream: true })
  }
  try { return object(JSON.parse(value + decoder.decode())) }
  catch { reject('请检查 JSON 格式。') }
}
