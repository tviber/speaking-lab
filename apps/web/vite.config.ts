import { fileURLToPath } from 'node:url'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
export default defineConfig({
  root: path('.'),
  plugins: [svelte()],
  build: { outDir: path('../../dist'), emptyOutDir: true },
  server: {
    host: '127.0.0.1',
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:4317', ws: true } },
    fs: {
      strict: true,
      allow: [path('.'), path('../../packages'), path('../../node_modules')],
      deny: ['.env', '.env.*', '**/.git/**', '**/*.{crt,pem,key}', '**/*.{sqlite,sqlite3,db}*', '**/data/**'],
    },
  },
})
