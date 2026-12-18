import { defineConfig } from '@playwright/test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const browser = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:44317',
    viewport: { width: 390, height: 844 },
    launchOptions: { executablePath: browser, args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'] },
    trace: 'retain-on-failure',
  },
  webServer: [{
    command: 'bun apps/server/index.ts',
    url: 'http://127.0.0.1:44317/healthz',
    env: {
      SPEAKING_PORT: '44317', SPEAKING_RETEST_HOURS: '0',
      SPEAKING_DATA_DIR: join(tmpdir(), `speaking-lab-e2e-${crypto.randomUUID()}`),
      SPEAKING_PUBLIC_ORIGIN: '', SPEAKING_PASSWORD: '', SPEAKING_DEV_ORIGIN: '',
      DASHSCOPE_API_KEY: '', DASHSCOPE_WORKSPACE_ID: '', OPENAI_API_KEY: '',
      SPEAKING_LLM_KEY: '', SPEAKING_LLM_MODEL: '', SPEAKING_LLM_BASE_URL: '',
      SPEAKING_COHERE_GGUF: '', SPEAKING_TRANSCRIBE_CLI: ''
    },
  }, {
    command: 'bun e2e/live-server.ts',
    url: 'https://127.0.0.1:44319/healthz',
    ignoreHTTPSErrors: true,
  }],
})
