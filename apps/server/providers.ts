import type { Database } from 'bun:sqlite'
import { createAssessor } from './training/assessor.ts'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { json, object, reject, text } from './media/validate.ts'
import {
  defaultModel, canCall, detect, kind, kinds, model, validId,
  type Provider, type ProviderId, type Model, type Kind
} from '../../packages/protocol/providers.ts'

export type Credentials = { dashscope?: string; openai?: string; workspace?: string }
type Get = (url: string, init: RequestInit) => Promise<Response>
const limit = 1500
const providers: ProviderId[] = ['dashscope', 'openai']
type Draft = Pick<Provider, 'models' | 'enabled' | 'name' | 'revision' | 'synced'>

async function discover(endpoint: string, key: string, get: Get) {
  const signal = AbortSignal.timeout(12000)
  const found = new Map<string, Kind>()
  let bytes = 0, count = 0
  for (let page = 1; page <= 40; page++) {
    const url = endpoint.endsWith('/api/v1/models') ? endpoint + '?page_size=50&page_no=' + page : endpoint
    const res = await get(url, { redirect: 'error', signal, headers: { Authorization: 'Bearer ' + key } })
    if (!res.ok || !res.body) {
      await res.body?.cancel()
      throw new Error('Catalog unavailable')
    }
    const chunks = []
    for await (const part of res.body) {
      if ((bytes += part.byteLength) > 6 * 1024 * 1024) throw new Error('Response too large')
      chunks.push(part)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const list = body.output?.models ?? body.data
    if (!Array.isArray(list) || !list.length || (count += list.length) > limit) break
    for (const entry of list) {
      const id = entry?.model ?? entry?.id
      if (validId(id) && !id.includes(key))
        found.set(id, detect(id, [entry.capabilities, entry.modalities, entry.input_modalities, entry.output_modalities].flat()))
    }
    if (url === endpoint || count >= body.output?.total) {
      if (found.size) return found
      break
    }
  }
  throw new Error('Invalid catalog')
}

export function createProviders(db: Database, keys: Credentials = {}, get: Get = fetch) {
  if (keys.workspace && !/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(keys.workspace))
    throw new Error('Invalid DashScope workspace ID')
  const host = keys.workspace ? keys.workspace + '.cn-beijing.maas.aliyuncs.com' : 'dashscope.aliyuncs.com'
  const endpoints = {
    dashscope: 'https://' + host + (keys.workspace ? '/api/v1/models' : '/compatible-mode/v1/models'),
    openai: 'https://api.openai.com/v1/models'
  }
  db.exec('CREATE TABLE IF NOT EXISTS providers (id TEXT PRIMARY KEY, draft TEXT NOT NULL)')
  const read = db.query<{draft:string}, [string]>('SELECT draft FROM providers WHERE id=?')
  const write = db.query('INSERT OR REPLACE INTO providers VALUES(?,?)')
  function load(id: ProviderId): Provider {
    const stored = read.get(id)
    const draft: Draft = stored ? JSON.parse(stored.draft) : {
      name: id === 'dashscope' ? '阿里云百炼' : 'OpenAI', enabled: true, revision: 0, synced: null,
      models: id === 'dashscope' ? [model(defaultModel)] : []
    }
    return { ...draft, id, endpoint: endpoints[id], configured: !!keys[id]?.trim() }
  }
  const routes = new Hono()
  const pending = new Set<ProviderId>()
  routes.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({error:err.message},err.status)
    return c.json({error:'模型设置暂时不可用。'},500)
  })
  routes.get('/', c => c.json(providers.map(load)))
  function resolve(value: string) {
    const id = providers.find(x => x === value)
    if (!id) reject('找不到模型服务。',404)
    return load(id)
  }
  routes.get('/:id', c => c.json(resolve(c.req.param('id'))))
  routes.put('/:id', async c => {
    const input = await json(c.req.raw, 512 * 1024)
    const current = resolve(c.req.param('id'))
    if (current.revision !== input.revision) reject('配置已有更新，请刷新页面。',409)
    const name = text(input.name, 48)
    if (/sk-/i.test(name) || typeof input.enabled !== 'boolean' || !Array.isArray(input.models) ||
        input.models.length > limit || Object.keys(input).some(k => !['revision','enabled','name','models'].includes(k)))
      reject('请检查服务设置，密钥只能在服务器配置。')
    const seen = new Set<string>()
    const previous = new Map(current.models.map(m => [m.id, m]))
    const models = input.models.map(row => {
      const {id, selected, override} = object(row)
      if (!validId(id) || seen.has(id) || typeof selected !== 'boolean' ||
          !(override === null || typeof override === 'string' && Object.hasOwn(kinds,override)))
        reject('请检查模型 ID、类型或重复项。')
      seen.add(id)
      return {...(previous.get(id) ?? model(id,true)), selected, override: override as Kind | null}
    })
    const draft: Draft = { name, enabled: input.enabled, models, synced: current.synced, revision: current.revision + 1 }
    write.run(current.id,JSON.stringify(draft))
    return c.json(load(current.id))
  })
  routes.post('/:id/sync', async c => {
    const { id, configured, endpoint } = resolve(c.req.param('id'))
    if (!configured) reject('请在服务器配置 API Key，或先手动添加模型。',409)
    if (pending.has(id)) reject('正在同步，请稍后再试。',429)
    pending.add(id)
    try {
      const found = await discover(endpoint,keys[id]!,get)
      const current = load(id)
      const models: Model[] = current.models.map(m => ({ ...m, detected: found.get(m.id) ?? m.detected }))
      const known = new Set(models.map(m => m.id))
      for (const [mid, detected] of found)
        if (!known.has(mid)) models.push({ ...model(mid), detected, selected: false })
      if (models.length > limit) throw new Error('Catalog too large')
      const draft: Draft = { models, enabled: current.enabled, name: current.name, synced: Date.now(), revision: current.revision+1 }
      write.run(id,JSON.stringify(draft))
      return c.json(load(id))
    } catch {
      return c.json({ error:'未拉取到模型。请检查网络、地域与密钥，已有列表已保留，可手动添加。' },502)
    } finally { pending.delete(id) }
  })
  function voice(id: string) {
    const p = load('dashscope')
    if (!p.enabled || !p.configured || !p.models.some(m => m.id === id && canCall(m))) return
    return { key: keys.dashscope!, url: 'wss://' + host + '/api-ws/v1/realtime?model=' + encodeURIComponent(id) }
  }
  function coaching(provider: unknown, mid: unknown) {
    const id = providers.find(p => p === provider)
    if (!id || !validId(mid)) return
    const p = load(id)
    if (!p.enabled || !p.configured || !p.models.some(m => m.id === mid && m.selected && kind(m) === 'text')) return
    const baseUrl = id === 'dashscope' ? 'https://' + host + '/compatible-mode/v1' : 'https://api.openai.com/v1'
    return createAssessor({ baseUrl, model: mid, apiKey: keys[id]!, transport: get })
  }
  return { routes, voice, coaching }
}
