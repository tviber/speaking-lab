# 音频和转录

导入 WAV、M4A、MP3、FLAC、Ogg 或 WebM，默认最多 128 MiB、45 分钟。服务流式写入并计算原件 SHA-256；保留原件，用 FFmpeg 建立紧凑的回听副本。解码队列落 SQLite，同一实例最多处理一条，重启时接续未完成任务。上传、回听、任务状态与主站使用同一个认证，不再有单独的上传服务。

不需要模型就可通过「从播放位置添加片段」建立手工稿。核对角色后再用片段建立弱点；只有未重叠、确认是本人说的话才适合作为训练证据。删除来源时，来源的训练快照也会删除，请另外管理旧备份。

## 可选的 Cohere 本机转录

用 [transcribe.cpp v0.6.0](https://github.com/handy-computer/transcribe.cpp/tree/v0.6.0) 的 `transcribe-cli` 和对应的 [Cohere Transcribe 2.0 Nano GGUF](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf)。确保权重和 CLI 来自可信来源；导入环境变量后重启：

```dotenv
SPEAKING_COHERE_GGUF=/absolute/path/to/cohere-transcribe-2.0-nano-Q4_K_M.gguf
SPEAKING_TRANSCRIBE_CLI=/absolute/path/to/transcribe-cli
```

2C4G 且跑多个服务时默认保持关闭，先在另一台电脑跑，再导入 JSON。没有 Whisper 或云端音频回退。双人录音未确认角色前不生成个人指标。原始机器稿和人工校对分开；不同模型结果可同时保留，修改文字或区间后不复用旧对齐。

## 离线转录和导入

```sh
ffmpeg -i example.m4a -ac 1 -ar 16000 working.wav
transcribe-cli -m cohere.gguf -l en --style verbatim --timestamps word working.wav > transcript.txt
bun scripts/pack-transcript.ts example.m4a transcript.txt cohere-transcribe-2.0-nano v0.6.0-Q4_K_M > transcript.json
```

哈希绑定的是应用实际导入的**原始文件**，不要用下采样副本代替。把 `transcript.json` 导入该录音。API：`POST /api/recordings/:id/transcripts`。JSON 字段是 `sha256, engine, model, version, spans`；可选 `mode:"verbatim"`。片段字段 `startMs,endMs,text,speaker?,overlap?,words?`；单词字段 `startMs,endMs,text`。单位均为整数毫秒，角色可填 `user`、`assistant` 或 `unknown`；显式角色由导入者负责，哈希并不能证明标注或识别正确。

## 在相同文件上比较模型

`bun scripts/summarize-asr.ts labels.json nano.json full.json` 接收离线人工标注 `{sha256,marks:[{type,text,startMs,endMs}]}`。把漏写就影响训练的原句、填充词、重复分别标成 `error`、`filler`、`repeat`，保留实际错误写法。输出保留数及匹配的词边界偏差；只有片段时间时不报词边界偏差。此工具是人工抽查的补充，不做全量 WER，也不替代真录音校准。
