# Speaking Lab

单用户英语口语训练工作台。把一句实际说过的话保存为证据，练习后用不同题目做无提示复测。只在录音信息足够时显示语速和长停顿，不输出综合口语分数。

- **Svelte 5 + Vite + Vercel UI SDK**：录音校对、训练目标、复测。
- **Bun + Hono + bun:sqlite**：单个服务同时提供网页和 API；原生 SQL，媒体保存在私有目录。
- [Android 安装与每日对话](docs/voice.md)。支持离线回听、按量实时通话、模型管理和双手机导入。导入音频需自行确认说话人。Cohere 本机 ASR 和文本 LLM 都是可选的，不配置也能完整训练。

## 启动

需要 Bun（本仓库固定 1.4.5），音频处理需要 `ffmpeg` 和 `ffprobe`。

```bash
bun install --frozen-lockfile
bun run build
bun run start
# 打开 http://127.0.0.1:4317
```

开发使用 `bun run dev`，打开 `http://127.0.0.1:5173`。新代码使用独立的 `.speaking-lab-v3` 数据目录和 `lab-v3.sqlite`, 不读取旧版数据、不执行任何旧表迁移；旧分支及其数据可以原样保留。

## 第一次使用

1. **录音与校对**：导入文件，跟着原音校对说话人和区间。可以建立手工稿、导入带时间戳 JSON，或启用本地 Cohere。双人音频默认不猜谁是你。
2. **文字转录**：没有录音时粘贴自己说过的原文，也能建立证据。
3. 选择逐字原句、新建或归入弱点目标。手工确认后才写入训练证据；可选 AI 建议只处理经显式授权的文本。
4. 练习后显式安排复测；默认 72 小时后换一个相近情境的题目。先提交，再看到目标证据并标记「独立使用」「提示后使用」「用错」「未观察到」。未观察到不算失败或成功。

[音频、转录和校准](docs/audio.md) · [指标口径](docs/fluency.md) · [2C4G 部署与备份](docs/remote.md)

## 验证

```bash
bun run build
bun test
bunx playwright install chromium
bun run test:e2e
```

测试使用临时数据库和生成的录音，不使用真实训练数据，不调用付费模型。
