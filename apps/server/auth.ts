import { createHash, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'

const sessionTtl = 7 * 24 * 3600
export function createAccess({password, publicOrigin, loopbackDevOrigin}: {
  password?: string; publicOrigin?: string; loopbackDevOrigin?: string
}) {
  const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])
  const external = publicOrigin ? new URL(publicOrigin) : null
  if (external && (external.protocol !== 'https:' || external.origin !== publicOrigin || !password || password.length < 16)) {
    throw new Error('SPEAKING_PUBLIC_ORIGIN requires an exact HTTPS origin and a password of at least 16 characters.')
  }
  const dev = loopbackDevOrigin ? new URL(loopbackDevOrigin) : null
  if (dev && (!loopback.has(dev.hostname) || dev.origin !== loopbackDevOrigin || dev.protocol !== 'http:' || external))
    throw new Error('Development origin must be loopback HTTP and cannot be combined with public mode.')
  const secret = password ? createHash('sha256').update(password).digest() : null
  const key = external ? '__Host-speaking-lab' : 'speaking-lab'
  const cookie = { httpOnly: true, secure: !!external, sameSite: 'Strict' as const, path: '/' }
  const sessions = new Map<string, number>()
  const expires = () => Date.now() + sessionTtl * 1000
  const fail = (c: Context, error: string, status: 400 | 401 | 403 | 429) => c.json({ error }, status)
  const authenticated = (c: Context) => {
    if (!secret) return true
    const value = getCookie(c, key)
    return !!value && (sessions.get(value) ?? 0) > Date.now()
  }
  let failures = 0
  let resetAt = 0
  return {
    required: !!secret,
    authenticated,
    validate(c: Context): Response | undefined {
      const host = c.req.header('host') ?? new URL(c.req.url).host
      let hostOrigin: URL
      try {
        hostOrigin = new URL(`http://${host}`)
        // Reject path, fragments, credentials and other non-Host syntax.
        if (hostOrigin.username || hostOrigin.password || /[\s,\/#?\\@]/.test(host)) throw new Error('Invalid host')
      } catch { return fail(c, '地址不被允许。', 403) }
      if (external ? host.toLowerCase() !== external.host : !loopback.has(hostOrigin.hostname))
        return fail(c, '地址不被允许。', 403)
      if (c.req.header('Sec-Fetch-Site') === 'cross-site') return fail(c, '不允许跨站访问。', 403)
      if (!['GET','HEAD'].includes(c.req.method)) {
        const origin = c.req.header('Origin')
        const from = external?.origin ?? `http://${host}`
        // Local command-line clients need not supply Origin. Browser cookie writes do.
        if (origin ? origin !== from && origin !== dev?.origin : !!secret)
          return fail(c, '不允许这个来源写入。', 403)
      }
    },
    async login(c: Context) {
      if (!secret) return c.json({ authenticated: true })
      if (Date.now() >= resetAt) {
        failures = 0
        resetAt = Date.now() + 60_000
      }
      if (failures >= 10) {
        c.header('Retry-After', String(Math.ceil((resetAt - Date.now()) / 1000)))
        return fail(c, '登录尝试过多，稍后再试。', 429)
      }
      // Count in-flight checks too, so simultaneous requests cannot exceed the budget.
      failures++
      const input: unknown = await c.req.json()
      const candidate = typeof input === 'object' && input !== null && 'password' in input ? input.password : null
      if (typeof candidate !== 'string' || candidate.length > 512 ||
          !timingSafeEqual(secret, createHash('sha256').update(candidate).digest()))
        return fail(c, '密码不正确。', 401)
      failures = 0
      const previous = getCookie(c, key)
      if (previous) sessions.delete(previous)
      for (const [id, until] of sessions) if (until <= Date.now()) sessions.delete(id)
      while (sessions.size >= 64) sessions.delete(sessions.keys().next().value!)
      const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
      sessions.set(token, expires())
      setCookie(c, key, token, { ...cookie, maxAge: sessionTtl })
      return c.json({ authenticated: true })
    },
    logout(c: Context) {
      const token = getCookie(c, key)
      if (token) sessions.delete(token)
      deleteCookie(c, key, cookie)
      return c.body(null, 204)
    }
  }
}
