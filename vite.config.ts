import { resolve } from 'node:path'
import { defineConfig, loadEnv, normalizePath } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['SPEAKING_', 'PORT'])
  const dbPath = normalizePath(resolve(env.SPEAKING_DB_PATH || '.data/speaking-lab.sqlite'))
  return {
    publicDir: false,
    server: {
      host: '127.0.0.1',
      proxy: { '/api': 'http://127.0.0.1:' + (env.PORT || 3000) },
      fs: {
        deny: [
          '.env', '.env.*', '*.{crt,pem}', '**/.git/**',
          '**/.data/**', '**/*.sqlite*', '**/*.media/**', dbPath, dbPath + '-*',
        ],
      },
    },
  }
})
