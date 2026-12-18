import workletCode from './pcm.js?raw'
import worklet from './pcm.js?worker&url'
import { api, send, recordingPath } from './api'
import type { Span, Recording } from '../../packages/protocol'

export type Take = { blob: Blob; spans: Span[]; model: string }
type Events = {
  status: (text:string) => void; caption: (text:string) => void
  finish: (take: Take | undefined, reason: string) => void
}

function wav(chunks: ArrayBuffer[], bytes: number) {
  const header = new DataView(new ArrayBuffer(44))
  const ascii = (offset:number, s:string) => [...s].forEach((c,i) => header.setUint8(offset+i,c.charCodeAt(0)))
  ascii(0,'RIFF')
  header.setUint32(4,bytes+36,true)
  ascii(8,'WAVEfmt ')
  header.setUint32(16,16,true)
  header.setUint16(20,1,true)
  header.setUint16(22,1,true)
  header.setUint32(24,16000,true)
  header.setUint32(28,32000,true)
  header.setUint16(32,2,true)
  header.setUint16(34,16,true)
  ascii(36,'data')
  header.setUint32(40,bytes,true)
  return new Blob([header,...chunks],{type:'audio/wav'})
}

export function record(model: string, topic: number, events: Events) {
  let stream: MediaStream | undefined, ctx: AudioContext | undefined, ws: WebSocket | undefined
  let stopped = false, ready = !model, playAt = 0, bytes = 0, reply = '', suppress = false
  let timer = window.setTimeout(() => stop('连接超时，请检查网络或改用本地录音。'),30000)
  const chunks: ArrayBuffer[] = []
  const turns = new Map<string,Partial<Span>>()
  const sources = new Set<AudioBufferSourceNode>()
  function silence() {
    suppress = true
    for (const s of sources) s.stop()
    sources.clear()
    playAt = 0
  }
  function interrupt() {
    silence()
    if (ws?.readyState === WebSocket.OPEN && ready) ws.send('interrupt')
    events.status('轮到你了')
  }
  function stop(reason = '') {
    if (stopped) return
    stopped = true
    window.clearTimeout(timer)
    silence()
    ws?.close()
    stream?.getTracks().forEach(t => t.stop())
    void ctx?.close()
    const spans: Span[] = []
    for (const {startMs,endMs,text} of turns.values()) {
      if (startMs == null || endMs == null || !text?.trim() || startMs < 0 || startMs >= Math.min(endMs,bytes/32)) continue
      spans.push({startMs,endMs:Math.min(endMs,bytes/32),text,speaker:'user',overlap:false})
    }
    events.finish(bytes ? {blob:wav(chunks,bytes),spans,model} : undefined,reason)
  }
  function begin() {
    ready = true
    window.clearTimeout(timer)
    timer = window.setTimeout(() => stop('已到 10 分钟上限。'),600000)
    events.status(model ? '已接通，请先开口' : '本地录音中')
  }
  function receive({data}: MessageEvent) {
    if (stopped || !ctx) return
    try {
      const e = JSON.parse(data)
      if (e.type === 'ready') begin()
      if (e.type === 'speech') { silence(); events.status('正在听你说') }
      if (e.type === 'stop') events.status('等待回应')
      if (e.id && ['speech','stop','user'].includes(e.type)) {
        const turn = turns.get(e.id) ?? {}
        if (e.type === 'speech' && Number.isSafeInteger(e.ms)) turn.startMs = e.ms
        if (e.type === 'stop' && Number.isSafeInteger(e.ms)) turn.endMs = e.ms
        if (e.type === 'user') { turn.text = e.text; events.caption('我 · ' + e.text) }
        turns.set(e.id,turn)
      }
      if (e.type === 'reply') { reply = ''; suppress = false; events.status('对方正在说') }
      if (e.type === 'caption' && !suppress) {
        reply = (reply + e.text).slice(-600)
        events.caption(reply)
      }
      if (e.type === 'done' && !suppress) events.status('可以随时接话')
      if (e.type !== 'audio' || suppress) return
      const pcm = new Int16Array(Uint8Array.from(atob(e.pcm),c => c.charCodeAt(0)).buffer)
      if (playAt > ctx.currentTime + 30) return stop('音频延迟过长，请重试。')
      const b = ctx.createBuffer(1,pcm.length,24000)
      b.copyToChannel(Float32Array.from(pcm,x => x/32768),0)
      const src = ctx.createBufferSource()
      src.buffer = b
      src.connect(ctx.destination)
      sources.add(src)
      src.onended = () => sources.delete(src)
      playAt = Math.max(ctx.currentTime,playAt)
      src.start(playAt)
      playAt += b.duration
    } catch { stop('音频格式异常，请稍后重试。') }
  }
  async function start() {
    try {
      ctx = new AudioContext({sampleRate:16000})
      await ctx.resume()
      if (stopped) return
      stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}})
      if (stopped) return stream.getTracks().forEach(t => t.stop())
      stream.getAudioTracks()[0].onended = () => stop('麦克风已断开。')
      // Some WebViews fetch worklet modules outside shouldInterceptRequest.
      // Keep the processor inside the signed bundle in the Android client.
      const packaged = location.origin === 'https://speaking.invalid' || document.documentElement.hasAttribute('data-android')
      const module = packaged ? URL.createObjectURL(new Blob([workletCode],{type:'text/javascript'})) : worklet
      try { await ctx.audioWorklet.addModule(module) }
      finally { if (packaged) URL.revokeObjectURL(module) }
      if (stopped) return
      const mic = new AudioWorkletNode(ctx,'microphone')
      ctx.createMediaStreamSource(stream).connect(mic).connect(ctx.destination)
      mic.port.onmessage = ({data}:MessageEvent<ArrayBuffer>) => {
        if (!ready || stopped) return
        if (ws && (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 128000)) return stop('网络较慢，已停止传输。')
        bytes += data.byteLength
        chunks.push(data)
        ws?.send(btoa(String.fromCharCode(...new Uint8Array(data))))
      }
      if (!model) return begin()
      events.status('正在连接百炼…')
      const url = new URL('/api/live',location.origin)
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      url.search = new URLSearchParams({model,topic:String(topic)}).toString()
      ws = new WebSocket(url)
      ws.onopen = () => ws?.send('consent')
      ws.onmessage = receive
      ws.onclose = ws.onerror = () => stop('连接中断，请检查网络和百炼配置，或改用本地录音。')
    } catch { stop('无法启动麦克风。请允许录音权限，检查安全连接或改用导入。') }
  }
  void start()
  return { interrupt, stop }
}

export async function saveTake(take: Take) {
  const item = await api<Recording>(recordingPath, {
    method:'POST',body:take.blob,headers:{'X-Filename':encodeURIComponent('Daily Story · ' +
      new Date().toLocaleDateString('zh-CN') + '.wav'),'X-Capture':'headset'}
  })
  const path = recordingPath + '/' + item.id
  if (take.spans.length && !item.transcriptId) {
    for (let i=0;i<40;i++) {
      const {durationMs,status} = await api<Recording>(path + '/status')
      if (durationMs) {
        await send(path + '/transcripts',{sha256:item.sha256,engine:'DashScope',model:take.model,version:'realtime-v1',spans:take.spans})
        return item.id
      }
      if (status === 'failed') break
      await new Promise(resolve => setTimeout(resolve,500))
    }
    throw new Error('原音已入库，转录尚未保存。稍后可重试。')
  }
  return item.id
}
