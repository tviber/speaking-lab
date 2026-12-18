// Local TLS fixture. Only the upstream is replaced, never the app or browser socket.
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../apps/server/app'
import { voiceSocket } from '../apps/server/live'
import { defaultModel } from '../packages/protocol/providers'
const dataDir = mkdtempSync(join(tmpdir(),'speaking-voice-'))
const key = join(dataDir,'key.pem'), cert = join(dataDir,'cert.pem')
const generated = Bun.spawnSync(['openssl','req','-newkey','rsa:2048','-x509','-nodes','-days','1','-subj','/CN=localhost','-keyout',key,'-out',cert])
if (generated.exitCode) throw new Error('Cannot create TLS fixture')
const mock = Bun.serve({
  hostname:'127.0.0.1',port:0,
  fetch(req,server) {
    if (!server.upgrade(req,{data:{count:0}})) return new Response('fixture')
  },
  websocket:{
    data: {} as {count:number},
    message(ws,raw) {
      const msg = JSON.parse(String(raw))
      const emit = (type:string,rest={}) => ws.send(JSON.stringify({type,item_id:'turn-1',...rest}))
      if (msg.type === 'session.update' && msg.session.turn_detection.type === 'server_vad') emit('session.updated')
      if (msg.type === 'response.cancel') {
        emit('response.done')
        emit('input_audio_buffer.speech_started',{item_id:'turn-2',audio_start_ms:1000})
      }
      if (msg.type !== 'input_audio_buffer.append' || Buffer.from(msg.audio,'base64').length !== 2048) return
      if (++ws.data.count === 1) emit('input_audio_buffer.speech_started',{audio_start_ms:0})
      if (ws.data.count === 16) {
        emit('input_audio_buffer.speech_stopped',{audio_end_ms:950})
        emit('conversation.item.input_audio_transcription.completed',{transcript:'Yesterday I goed out.'})
        emit('response.created')
        emit('response.audio.delta',{delta:Buffer.alloc(48000).toString('base64')})
        emit('response.audio_transcript.delta',{delta:'What happened next?'})
      }
    }
  }
})
const system = createApp({
  dataDir,publicOrigin:'https://127.0.0.1:44319',password:'speaking-test-only',keys:{dashscope:'sk-fixture-only'},
  catalog:async (url,init) => {
    if (url.endsWith('/chat/completions')) {
      const request = JSON.parse(String(init.body))
      if (request.model !== 'demo-text' || JSON.parse(request.messages[1].content).transcript !== 'Yesterday I goed out.')
        throw new Error('Unexpected review source')
      const items = [{kind:'grammar',name:'过去式',theme:'past',quote:'I goed out',target:'I went out'}]
      return Response.json({choices:[{message:{content:JSON.stringify({items})}}]})
    }
    return Response.json({data:[{id:defaultModel},{id:'qwen-tts-realtime'},{id:'demo-text'}]})
  },
  connect:({url,key}) => {
    if (url !== 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model='+defaultModel || key !== 'sk-fixture-only') throw new Error('Invalid target')
    return new WebSocket('ws://127.0.0.1:'+mock.port)
  }
})
const app = Bun.serve({hostname:'127.0.0.1',port:44319,tls:{cert:Bun.file(cert),key:Bun.file(key)},fetch:system.app.fetch,websocket:voiceSocket})
system.start()
process.on('SIGTERM',async () => {await app.stop(true);await mock.stop(true);await system.stop();rmSync(dataDir,{recursive:true,force:true});process.exit()})
