import { voiceSocket } from './live.ts'
import { createApp } from './app.ts'
import { createAssessor } from './training/index.ts'

process.umask(0o077)
const env = Bun.env
function integer(name: string, fallback: number, min: number, max: number) {
  const n = env[name] ? Number(env[name]) : fallback
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`Invalid ${name}.`)
  return n
}
if ((env.SPEAKING_LLM_KEY || env.SPEAKING_LLM_MODEL || env.SPEAKING_LLM_BASE_URL) &&
    !(env.SPEAKING_LLM_KEY && env.SPEAKING_LLM_MODEL)) throw new Error('Set both SPEAKING_LLM_KEY and SPEAKING_LLM_MODEL.')
const maxBytes = integer('SPEAKING_MAX_AUDIO_MIB', 128, 1, 256) * 1024 * 1024
const system = createApp({
  keys: { dashscope: env.DASHSCOPE_API_KEY, workspace: env.DASHSCOPE_WORKSPACE_ID, openai: env.OPENAI_API_KEY },
  dataDir: env.SPEAKING_DATA_DIR || '.speaking-lab-v3',
  publicOrigin: env.SPEAKING_PUBLIC_ORIGIN || undefined,
  password: env.SPEAKING_PASSWORD || undefined,
  loopbackDevOrigin: env.SPEAKING_DEV_ORIGIN || undefined,
  delayHours: integer('SPEAKING_RETEST_HOURS', 72, 0, 720),
  assessor: env.SPEAKING_LLM_KEY && env.SPEAKING_LLM_MODEL ? createAssessor({
    apiKey: env.SPEAKING_LLM_KEY, model: env.SPEAKING_LLM_MODEL,
    baseUrl: env.SPEAKING_LLM_BASE_URL || undefined
  }) : undefined,
  media: {
    maxBytes, maxDurationMs: integer('SPEAKING_MAX_AUDIO_MIN', 45, 1, 120) * 60_000,
    modelPath: env.SPEAKING_COHERE_GGUF || undefined, cli: env.SPEAKING_TRANSCRIBE_CLI || undefined,
  }
})
const server = Bun.serve({
  websocket: voiceSocket,
  hostname: '127.0.0.1', port: integer('SPEAKING_PORT',4317,1,65535), fetch: system.app.fetch,
  maxRequestBodySize: Math.max(maxBytes, 8 * 1024 * 1024), idleTimeout: 60
})
system.start()
console.log(`Speaking Lab: ${env.SPEAKING_PUBLIC_ORIGIN || server.url}`)
async function shutdown() {
  await server.stop(true)
  await system.stop()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
