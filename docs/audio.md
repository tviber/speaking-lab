# 录音 → 回听 → 训练

在运行 Speaking Lab 的电脑上安装 FFmpeg，确保终端可以运行 `ffmpeg -version`。**不需要 Python、模型、root 或 API 密钥就能手工校对。** 音频文件不发给 OpenAI。把备份、模型和语音样本放在项目目录以外，尤其不要提交私人录音。

1. 手机 A 开实时对话，手机 B 用自带录音机录一段。只收自己的声音时，A 戴耳机，B 靠近自己；要检查对话被插话的情况时，A 外放。录入他人声音前先征得同意。
2. 把文件传到运行服务的电脑，打开「录音回放」，选文件。仅确认没有录到对方时勾「只录到我自己」。双人录音默认所有片段为「不确定」，没有自动识别说话人。也可通过独立的认证上传服务导入。
3. 日常聊天选「自由聊天」。比较进步时，单独录约 60 秒、无提示的同类任务：叙述过去的一件事，或解释一个熟悉的过程。换相近难度的新题，不要读答案。任务类别、录音模式和分析版本会参与筛选。
4. 听到要标记的位置，点「从播放位置添加片段」，填写秒数、说话人和实际说法；机器稿可以直接修正。两个说话人被错分在同一段时，缩短原片段并新增另一段，不要把两人的话都记给自己。无法判断或疑似被打断的片段应标明。点击「回听」核对，**切换页面前点「保存校对」**。
5. 「只练这段」或「用本人发言开始专项练习」会以已保存版本建立一份训练会话快照。只纳入明确的、非重叠的本人发言。超过 12,000 字符时选择单段。相同快照不会重复计数，后续修改不覆盖过去的训练证据。旧会话中仍可听到原来的位置。

## 可选的自动转录

使用本地 CPU 的英文 faster-whisper，按单任务串行处理。下面是 macOS / Linux 的安装示例（Python 3.11 或 3.12）。安装和下载模型需要网络，转录时只读取本地模型。可替换成本地已有的兼容模型目录。

```sh
python3.11 -m venv "$HOME/.venvs/speaking-lab"
source "$HOME/.venvs/speaking-lab/bin/activate"
python -m pip install "faster-whisper==1.2.1"
python -c 'from huggingface_hub import snapshot_download; from pathlib import Path; snapshot_download("Systran/faster-whisper-tiny.en", local_dir=str(Path.home()/".models"/"speaking-tiny-en"), allow_patterns=["*.json","model.bin","vocabulary.*"])'
python -c 'import sys; from pathlib import Path; print("SPEAKING_PYTHON=" + sys.executable); print("SPEAKING_ASR_MODEL=" + str(Path.home()/".models"/"speaking-tiny-en"))'
```

将最后两行输出复制到项目根目录的 `.env`，重启服务。不要填模型名或 URL，目录至少应包含 `model.bin`、`config.json` 和 `tokenizer.json`。导入新录音会自动排队；旧手工录音或转录失败的录音可点击「本地转录」。手工编辑过的草稿不会因转录完成而被覆盖。需要改用机器稿时，从「原始机器转录」中选择恢复，然后保存。

若提示「转录失败」，可以先用**自己选定的测试文件**检查 Python 环境。只给适配器传 16 kHz、单声道、有符号 PCM16 WAV，不能将原始 M4A 路径直接交给它：

```sh
ffmpeg -i example.m4a -ac 1 -ar 16000 -c:a pcm_s16le -bitexact example.wav
python scripts/transcribe.py "$HOME/.models/speaking-tiny-en" example.wav
```

适配器输出 JSON，包含模型指纹、引擎版本、毫秒段落和词时间戳。小模型可能漏掉重复、填充词、甚至把语法错误自动纠正；回听的优先级高于机器稿。修改片段文字或边界后不会挪用旧词时间戳，缺少可靠词对齐时不报长停顿率。不能用这些结果判定口音、音素准确度或谁先打断谁。

## 存储与恢复

- 支持常见 WAV、M4A、MP3、FLAC、Ogg、WebM，单条最大 128 MiB、45 分钟。必须能用 FFmpeg 解码。原件不修改，播放器与转录使用同时间轴的 16 kHz 单声道 WAV 副本（约 1.92 MB/分钟），不是增强或合成语音。相同文件按字节去重，首次导入的录音模式和任务类别不变。
- 录音保存在 SQLite 文件旁的 `<数据库名>.media/`，数据库记录片段、机器稿、人工稿和任务进度。不要单独移动或恢复其中一部分。停止服务后备份数据库和整个媒体目录。同一数据库只允许运行一个录音工作进程；异常退出后，重新启动能接续未完成的排队任务，从头处理上次中断的录音。
- 删除录音会一并删除所有关联快照、训练证据和原音文件；删除单个会话不会影响其他快照，最后一个关联会话删除时才回收原音。此处的删除不等于安全擦除系统快照、日志或个人备份。
