export const kinds = { text: '文本', audio: '普通音频', realtime: '实时语音' }
export type Kind = keyof typeof kinds
export type Model = {
  id: string; detected: Kind; override: Kind | null; selected: boolean; manual: boolean
}
export type ProviderId = 'dashscope' | 'openai'
export type Provider = {
  id: ProviderId; name: string; enabled: boolean; configured: boolean; endpoint: string
  models: Model[]; revision: number; synced: number | null
}
export const defaultModel = 'qwen-audio-3.1-realtime-flash'
export const validId = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/.test(s) && !/^sk-/i.test(s)
export function detect(id: string, capabilities: unknown = []): Kind {
  const flags = Array.isArray(capabilities) ? capabilities.filter(x => typeof x === 'string').join(' ') : ''
  if (/realtime-(chatting|omni)/i.test(flags)) return 'realtime'
  const single = /(?:^|[-_. ])(?:tts|asr|stt|whisper|transcrib\w*|translat\w*|speech|voice-design)(?:$|[-_. ])/i
  if (single.test(id)) return 'audio'
  if (/(?:^|[-_. ])real-?time(?:$|[-_. ])/i.test(id)) return 'realtime'
  return single.test(flags) || /audio|omni|speech|voice|sound/i.test(id + ' ' + flags) ? 'audio' : 'text'
}
export const model = (id: string, manual = false): Model =>
  ({ id, detected: detect(id), override: null, selected: true, manual })
export const kind = (m: Model) => m.override ?? m.detected
// A classification is not permission to use an arbitrary backend or protocol.
export const canCall = (m: Model) => m.selected && kind(m) === 'realtime' &&
  /^qwen-audio-3\.[01]-realtime-(flash|plus)$/.test(m.id)
export const topics = [
  'What surprised you today?', 'What made you laugh today?', 'Who helped you recently?',
  'What did you learn today?', 'What changed your plans?', 'What was worth the wait?', 'What made today different?'
]
