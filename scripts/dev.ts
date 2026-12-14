export {}
const children = [
  Bun.spawn(['bun', '--watch', 'apps/server/index.ts'], {
    stdout: 'inherit', stderr: 'inherit', env: { ...process.env, SPEAKING_PORT: '4317', SPEAKING_DEV_ORIGIN: 'http://127.0.0.1:5173' }
  }),
  Bun.spawn(['bun', 'x', 'vite', '--config', 'apps/web/vite.config.ts', '--host', '127.0.0.1', '--port', '5173', '--strictPort'], {
    stdout: 'inherit', stderr: 'inherit'
  })
]
const stop = () => children.forEach(p => p.kill())
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
const code = await Promise.race(children.map(p => p.exited))
stop()
await Promise.all(children.map(p => p.exited))
process.exitCode = code
