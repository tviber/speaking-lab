# 录音 → 回听 → 训练

在运行 Speaking Lab 的电脑上安装 FFmpeg，确保终端可以运行 `ffmpeg -version`。**不需要模型、root 或 API 密钥就能手工校对。** 音频文件不发给 OpenAI。把备份、模型和语音样本放在项目目录以外，尤其不要提交私人录音。

1. 手机 A 开实时对话，手机 B 用自带录音机录一段。只收自己的声音时，A 戴耳机，B 靠近自己；要检查对话被插话的情况时，A 外放。录入他人声音前先征得同意。
2. 把文件传到运行服务的电脑，打开「录音回放」，选文件。仅确认没有录到对方时勾「只录到我自己」。双人录音默认所有片段为「不确定」，没有自动识别说话人。也可通过独立的认证上传服务导入。
3. 日常聊天选「自由聊天」。比较进步时，单独录约 60 秒、无提示的同类任务：叙述过去的一件事，或解释一个熟悉的过程。换相近难度的新题，不要读答案。任务类别、录音模式和分析版本会参与筛选。
4. 听到要标记的位置，点「从播放位置添加片段」，填写秒数、说话人和实际说法；机器稿可以直接修正。两个说话人被错分在同一段时，缩短原片段并新增另一段，不要把两人的话都记给自己。无法判断或疑似被打断的片段应标明。点击「回听」核对，**切换页面前点「保存校对」**。
5. 「只练这段」或「用本人发言开始专项练习」会以已保存版本建立一份训练会话快照。只纳入明确的、非重叠的本人发言。超过 12,000 字符时选择单段。相同快照不会重复计数，后续修改不覆盖过去的训练证据。旧会话中仍可听到原来的位置。

## 自动转录可放在手机或电脑，服务不绑模型

优先验证 [Cohere Transcribe 2 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) 的逐字输出、语法错误保留和词时间戳；较大模型用作对照。不是先假定某个模型在 K60 Pro 上一定更快或更准。先拿同一段真实对话，对照原音查重复、填充词、语法错误与时间戳，再比较设备速度和温度。不要用只有文本、没有词级时间戳的导出结果做停顿分析。

### 手机或其他设备先转录

导入原录音，然后在这条录音的「导入设备上的逐字转录」选 JSON。可从 [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp/blob/v0.6.0/docs/models/cohere-v2.md) 的单文件输出打包。例如在有该工具的设备上处理下采样副本，把 stdout 保存到文件：

```sh
ffmpeg -i example.m4a -ac 1 -ar 16000 -c:a pcm_s16le -bitexact working.wav
transcribe-cli -m /path/to/cohere-transcribe-2.0-nano-Q8_0.gguf -l en --style verbatim --timestamps word working.wav > transcript.txt
```

回到电脑，用**原始**文件（与上传文件逐字节相同，不是 FFmpeg 副本）打包。版本值应包含模型、量化和运行时版本；它会用于区分趋势：

```sh
node scripts/pack-transcript.ts example.m4a transcript.txt transcribe.cpp-v0.6.0-cohere-nano-q8 > transcript.json
```

JSON 约定为 `{schema:"speaking-lab.timed-transcript.v1", mode:"verbatim", audioSha256, version, spans}`。片段为 `{startMs,endMs,text,words?}`，词为 `{startMs,endMs,text}`，时间都是相对原音的整数毫秒。缺失词时间戳时省略字段，不猜。也可以向本机 `PUT /api/recordings/:id/recognized` 发送同一份 JSON；录音先手工导入或用手机上传。哈希用来绑定文件，不证明设备识别的文字正确。已有机器稿不会被覆盖，人工校对独立保留。外放录音导入后仍需确认说话人。这是设备结果接入，不含 Android 原生录音器或经过验证的 K60 推理安装包。

### 可选：运行服务的电脑自动转录

从 [transcribe.cpp v0.6.0](https://github.com/handy-computer/transcribe.cpp/tree/v0.6.0) 构建 `transcribe-cli` 示例，下载与该引擎匹配的 [Nano GGUF](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf) 或 [完整模型 GGUF](https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf)。安装工具和下载权重需要网络；转录时只读取本机文件，不调用云服务。

```sh
cmake -S /path/to/transcribe.cpp -B /path/to/transcribe.cpp/build -DCMAKE_BUILD_TYPE=Release
cmake --build /path/to/transcribe.cpp/build --target transcribe-cli --parallel
```

在项目根目录的 `.env` 添加以下两行，然后重启。不开启时不下载、不排队、不发出录音；旧的 Whisper 配置不再使用。

```dotenv
SPEAKING_COHERE_GGUF=/absolute/path/to/cohere-transcribe-2.0-nano-Q8_0.gguf
SPEAKING_TRANSCRIBE_CLI=/absolute/path/to/transcribe-cli
```

导入新录音会排队，本地模型失败可重试，既有的转录和训练证据不迁移、不覆盖。机器转录可能仍会漏掉真实口语错误；回听优先。修改文字或边界后不复用旧词时间戳。

## 存储与恢复

- 支持常见 WAV、M4A、MP3、FLAC、Ogg、WebM，单条最大 128 MiB、45 分钟。必须能用 FFmpeg 解码。原件不修改，播放器与转录使用同时间轴的 16 kHz 单声道 WAV 副本（约 1.92 MB/分钟），不是增强或合成语音。相同文件按字节去重，首次导入的录音模式和任务类别不变。
- 录音保存在 SQLite 文件旁的 `<数据库名>.media/`，数据库记录片段、机器稿、人工稿和任务进度。不要单独移动或恢复其中一部分。停止服务后备份数据库和整个媒体目录。同一数据库只允许运行一个录音工作进程；异常退出后，重新启动能接续未完成的排队任务，从头处理上次中断的录音。
- 删除录音会一并删除所有关联快照、训练证据和原音文件；删除单个会话不会影响其他快照，最后一个关联会话删除时才回收原音。此处的删除不等于安全擦除系统快照、日志或个人备份。
