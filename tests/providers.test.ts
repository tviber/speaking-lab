import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createProviders } from '../apps/server/providers'
import { detect, defaultModel, canCall, model, type Provider } from '../packages/protocol/providers'

test('audio-only products including realtime TTS and ASR never authorize voice chat', () => {
  for (const id of ['whisper-1','qwen-tts-realtime','qwen3-asr-flash-realtime','gpt-audio','qwen-omni','gpt-4o-transcribe'])
    expect(detect(id)).toBe('audio')
  expect(detect('gpt-realtime')).toBe('realtime')
  expect(detect('qwen-plus')).toBe('text')
  expect(detect('test',['Realtime-Chatting'])).toBe('realtime')
  expect(canCall({...model('whisper-1'),override:'realtime'})).toBeFalse()
  expect(canCall({...model(defaultModel),override:'audio'})).toBeFalse()
  expect(canCall(model(defaultModel))).toBeTrue()
})

test('paginated fixed origin discovery, persistence, stale writes, secret redaction and failed refresh',async () => {
  const db = new Database(':memory:')
  const keys = {dashscope:'sk-fixture-only',workspace:'ws-example'}
  const base = '/dashscope'
  let fail = false, calls = 0
  const create = () => createProviders(db,keys,async (url,init) => {
    calls++
    expect(init.redirect).toBe('error')
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer ' + keys.dashscope)
    expect(url).toBe('https://ws-example.cn-beijing.maas.aliyuncs.com/api/v1/models?page_size=50&page_no='+calls)
    if (fail) return new Response(keys.dashscope,{status:401})
    const models = Array.from({length:50},(_,i) => ({model:'name-'+((calls-1)*50+i),capabilities:['ASR']}))
    return Response.json({output:{models,total:100}})
  })
  const service = create()
  const fetchModels = () => service.routes.request(base+'/sync',{method:'POST'})
  const put = (data:unknown) => service.routes.request(base,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  const p = await (await fetchModels()).json() as Provider
  expect(calls).toBe(2)
  expect(p.models.length).toBe(101)
  expect(JSON.stringify(p)).not.toContain(keys.dashscope)
  expect(p.models[2].detected).toBe('audio')
  expect(service.voice(defaultModel)?.url).toBe('wss://ws-example.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model='+defaultModel)
  const draft = {revision:p.revision,enabled:true,name:'My Lab',models:[{...p.models[0],override:'audio'},model('manual')]}
  expect((await put({...draft,endpoint:'http://example.org'})).status).toBe(400)
  expect((await put({...draft,models:[model('bad?token')]})).status).toBe(400)
  expect((await put(draft)).status).toBe(200)
  expect((await put(draft)).status).toBe(409)
  expect(create().voice(defaultModel)).toBeUndefined()
  calls = 0
  const latest = await (await fetchModels()).json() as Provider
  expect(latest.models[0].override).toBe('audio')
  expect(latest.models[1].manual).toBeTrue()
  fail = true
  calls = 0
  const failed = await fetchModels()
  expect(failed.status).toBe(502)
  expect(await failed.text()).not.toContain(keys.dashscope)
  expect(await (await create().routes.request(base)).json()).toEqual(latest)
  expect((await service.routes.request('/constructor')).status).toBe(404)
  expect(() => createProviders(db,{workspace:'evil.com/'})).toThrow()
  db.close()
})
