import type { Source, Task, Capture } from '../../packages/protocol'

export type Config = { authenticated: boolean; authRequired: boolean; aiAvailable: boolean; delayHours: number }
export type Selection = { source: Source; text: string }
export const recordingPath = '/api/recordings'
export const trainingPath = '/api/training'

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { ...init, redirect: 'error' })
  if (response.status === 401 && path !== '/api/login') window.dispatchEvent(new Event('sessionexpired'))
  if (response.status === 204) return undefined as T
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(data?.error || ('请求失败 · ' + response.status))
  }
  return response.json()
}

export const send = <T = void>(path: string, data: unknown = {}, method = 'POST') =>
  api<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
export const message = (e: unknown) => e instanceof Error ? e.message : '没有完成，请重试。'
export const date = (iso: string) => new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
export const time = (ms: number) =>
  Math.floor(ms / 60_000).toString().padStart(2, '0') + ':' + (ms % 60_000 / 1000).toFixed(1).padStart(4, '0')
export const tasks: Record<Task, string> = {
  'narrative-60s-v1': '60 秒 · 讲述经历', 'explanation-60s-v1': '60 秒 · 解释过程',
}
export const captures: Record<Capture, string> = { duplex: '外放对话', headset: '只录本人', unknown: '不确定' }
