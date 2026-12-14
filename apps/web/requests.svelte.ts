import { api, message } from './api'
import type { Page } from '../../packages/protocol'

export function operation() {
  let busy = $state(false)
  let error = $state('')
  return {
    get busy() { return busy },
    get error() { return error },
    async run(task: () => Promise<void>) {
      if (busy) return
      busy = true
      error = ''
      try { await task() }
      catch (e) { error = message(e) }
      finally { busy = false }
    },
  }
}

export function pages<T>(path: () => string, limit = 15) {
  let previous = $state<string[]>([])
  let page = $state.raw<Page<T>>()
  const request = operation()

  function load(stack: string[]) {
    return request.run(async () => {
      const url = new URL(path(), location.origin)
      url.searchParams.set('limit', String(limit))
      if (stack.length) url.searchParams.set('cursor', stack.at(-1)!)
      page = await api<Page<T>>(url.href)
      previous = stack
    })
  }
  return {
    get items() { return page?.items ?? [] },
    get loaded() { return page !== undefined },
    get more() { return Boolean(page?.next) },
    get index() { return previous.length + 1 },
    get busy() { return request.busy },
    get error() { return request.error },
    next: () => page?.next && load([...previous, page.next]),
    back: () => load(previous.slice(0, -1)),
    reload: () => load(previous),
    first: () => load([]),
    replace(item: T, match: (candidate: T) => boolean) {
      if (!page) return
      const items = page.items.slice()
      const index = items.findIndex(match)
      if (index >= 0) items[index] = item
      page = { ...page, items }
    },
  }
}
