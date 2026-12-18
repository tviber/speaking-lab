import type { Context } from 'hono'
import type { WSEvents, WSContext } from 'hono/ws'
import { upgradeWebSocket, websocket } from 'hono/bun'
import { topics } from '../../packages/protocol/providers.ts'

export const voiceSocket = { ...websocket, maxPayloadLength: 16384, idleTimeout: 30,
  backpressureLimit: 512 * 1024, closeOnBackpressureLimit: true }
type Target = { url: string; key: string }
export type Connect = (target: Target) => WebSocket
const connectBun: Connect = ({url,key}) => {
  // Bun adds options to the DOM constructor at runtime.
  const Socket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket
  return new Socket(url, {headers:{ Authorization:'Bearer ' + key }})
}

export function liveRoute(voice: (id: string) => Target | undefined, authenticated: (c: Context) => boolean,
  origin?: string, connect = connectBun) {
  let active = 0
  return (c: Context) => {
    if (c.req.header('origin') !== (origin ?? 'http://' + c.req.header('host'))) return c.body(null,403)
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return c.body(null,426)
    const mid = c.req.query('model') ?? ''
    const target = voice(mid)
    const prompt = topics[Number(c.req.query('topic'))]
    if (!target || !prompt) return c.body(null,400)
    if (active >= 2) return c.body(null,429)
    let upstream: WebSocket | undefined
    let timeout: ReturnType<typeof setTimeout>, check: ReturnType<typeof setInterval>
    let closed = false, ready = false, responding = false, muted = false
    let bytes = 0, started = 0
    function end(client?: WSContext) {
      if (closed) return
      closed = true
      active--
      clearTimeout(timeout)
      clearInterval(check)
      upstream?.close()
      client?.close(1011,'Voice session ended')
    }
    const send = (type: string, extra = {}) =>
      upstream?.send(JSON.stringify({event_id:crypto.randomUUID(),type,...extra}))
    function start(client: WSContext) {
      upstream = connect(target!)
      upstream.onopen = () => send('session.update', {session:{
        instructions: 'Coach spoken English. Ask one short, friendly follow-up at a time in English. The learner speaks first. Daily story: ' + prompt,
        modalities:['text','audio'], input_audio_format:'pcm', output_audio_format:'pcm',
        input_audio_transcription:{language:'en'}, turn_detection:{type:'server_vad'}
      }})
      upstream.onclose = upstream.onerror = () => end(client)
      upstream.onmessage = event => {
        if (closed) return
        try {
          if (typeof event.data !== 'string' || event.data.length > 512000 || event.data.includes(target!.key)) return end(client)
          const e = JSON.parse(event.data)
          // Never forward provider objects, errors, credentials or arbitrary client commands.
          const emit = (type: string, extra = {}) => client.send(JSON.stringify({type,...extra}))
          const id = typeof e.item_id === 'string' ? e.item_id.slice(0,128) : ''
          switch (e.type) {
            case 'session.updated':
              if (ready) break
              clearTimeout(timeout)
              ready = true
              started = Date.now()
              timeout = setTimeout(() => end(client), 605000)
              emit('ready')
              break
            case 'input_audio_buffer.speech_started':
              muted = true
              emit('speech',{id,ms:e.audio_start_ms})
              break
            case 'input_audio_buffer.speech_stopped':
              emit('stop',{id,ms:e.audio_end_ms})
              break
            case 'conversation.item.input_audio_transcription.completed':
              if (typeof e.transcript === 'string') emit('user',{id,text:e.transcript.slice(0,12000)})
              break
            case 'response.created':
              responding = true
              muted = false
              emit('reply')
              break
            case 'response.audio.delta':
              if (!muted && typeof e.delta === 'string') emit('audio',{pcm:e.delta})
              break
            case 'response.audio_transcript.delta':
              if (!muted && typeof e.delta === 'string') emit('caption',{text:e.delta.slice(0,4096)})
              break
            case 'response.done':
              responding = false
              emit('done')
              break
            case 'error': end(client)
          }
        } catch { end(client) }
      }
    }
    const events: WSEvents = {
      onOpen(_,client) {
        active++
        if (active > 2) return end(client)
        timeout = setTimeout(() => end(client),15000)
        check = setInterval(() => {
          if (!authenticated(c) || !voice(mid)) end(client)
        },2000)
      },
      onMessage({data},client) {
        if (closed) return
        if (data === 'consent' && !upstream) return start(client)
        if (!ready || !upstream || upstream.bufferedAmount > 128000) return end(client)
        if (data === 'interrupt') {
          if (responding && !muted) send('response.cancel')
          muted = true
          return
        }
        if (typeof data !== 'string' || !/^[a-zA-Z0-9+/]{100,12000}={0,2}$/.test(data) ||
            (bytes += data.length) > (Date.now() - started + 2000) * 44) return end(client)
        send('input_audio_buffer.append',{audio:data})
      },
      onError: (_,client) => end(client),
      onClose: () => end(),
    }
    return upgradeWebSocket(c,events)
  }
}
