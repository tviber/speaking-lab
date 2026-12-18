# Android 与每日对话

## 手机入口

安装 APK 后，可选「先练一题」离线录音并回听。离开页面会丢弃临时录音。使用当前 Android System WebView，首次录音时允许麦克风权限。需要 Android 8 或以上及支持 AudioWorklet 的 WebView。

连接工作区需要部署这个分支的 [HTTPS 服务](remote.md)。输入自己信任的源，例如 `https://speak.example.com`，不含路径、用户名和密码。应用记住地址，返回到根页再按系统返回键可切换。切换前可退出登录。界面资源随 APK 打包，服务器提供 API、音频存储和 WebSocket。反向代理须保留 Host、Origin 和 WebSocket Upgrade。不要把 API Key 写进 APK、地址、模型名或前端环境变量。

- **实时对话**。在服务器设置北京地域的按量 `DASHSCOPE_API_KEY`，推荐同时设置业务空间 ID `DASHSCOPE_WORKSPACE_ID`。重启服务后，在「服务 → 阿里云百炼」确认已启用并选中 `qwen-audio-3.1-realtime-flash`。回到「练习 → 开始对话」，先查看模型和费用说明，再选择「同意并接通」。建议使用耳机。你先开口，系统根据说话起止自动接话，也可点「插话」停止播报。最长 10 分钟，切后台停止，断线不会自动重拨或切换计费模型。
- **回听和训练**。仅录麦克风输入，模型返回的音频只播放。结束后先回听，点「保存到录音库」才上传 WAV 到工作区。可用的本人转录按服务返回的时间戳匹配录音。缺少转录或末尾还未识别的部分可手动补录。使用「只练这段」选原话，明确同意后才可发送本段文字给评测服务。建议最多两条，核对后加入训练。练习完成后，默认 72 小时换题，先答再揭晓。
- **双手机**。也可用另一台手机录双方的声音，再点「导入录音 → 外放对话」，校对本人片段。单机模式「仅在本机录音」不连百炼，保存时才向自己的服务器发送。
- **模型目录**。服务页支持百炼与 OpenAI，后者使用独立的 `OPENAI_API_KEY`。服务已启用且服务器已配置密钥时，首次进入详情和缓存超过 24 小时后自动刷新，也可手动拉取。搜索后的全选和清空作用于全部匹配页。新拉取模型默认不勾选。已有条目和手动覆盖会保留，目录不代表已经获得调用权限。选择「自动」恢复识别。修改后点「保存更改」。密钥不写入 SQLite。
- **边界**。仅百炼 Qwen Audio 3.0 / 3.1 的 realtime flash 与 plus 适配当前语音协议。识别、合成和其他普通音频模型仅用于整理目录。标为实时不会给任意 ID 开通通话。已选的文本模型可用于支持 Chat Completions JSON 输出的评测，保留原有的 SPEAKING_LLM 配置。服务不支持、权限不足或网络错误时可以手动整理。

## 接口与排查

百炼北京业务空间模式通过 `https://{workspace}.cn-beijing.maas.aliyuncs.com/api/v1/models` 分页获取模型。未填工作空间时使用 `https://dashscope.aliyuncs.com/compatible-mode/v1/models` 兼容入口，若不支持目录可手动添加。实时上游路径为同一百炼主机下的 `/api-ws/v1/realtime`。OpenAI 目录使用 `https://api.openai.com/v1/models`。服务端限定地址，禁止通过模型编辑器指定 URL。目录失败时检查地域、密钥和网络。参考[查询模型列表](https://help.aliyun.com/zh/model-studio/list-models)、[WebSocket 接入](https://help.aliyun.com/en/model-studio/audio-realtime-websocket-access)、[客户端事件](https://help.aliyun.com/zh/model-studio/fun-audiochat-client-events)。

## 本地打包

Linux 需要 JDK 17+、Android SDK Platform 35、Build Tools 36.0.0、zip。使用仓库外的签名密钥和相同的密钥库与私钥密码。妥善保存签名文件，覆盖安装需要相同证书。

```sh
bun install --frozen-lockfile
bun run build
export ANDROID_HOME=/path/to/sdk
export LAB_KEYSTORE=/private/path/speaking.p12
export LAB_ALIAS=speaking
read -rs LAB_STORE_PASS
export LAB_STORE_PASS
android/build.sh
unset LAB_STORE_PASS
adb install -r dist-android/Speaking-Lab.apk
```

脚本执行 zipalign、apksigner 和 SHA-256 校验。可通过 ANDROID_JAR、ECJ_JAR 指定独立平台 jar 和 Eclipse 编译器。自动化验收使用 OpenSSL 生成临时 TLS 证书，通过真实 HTTPS、WSS 和模拟上游验证对话。设置 SPEAKING_SHOTS 目录可保留测试截图。Android 权限弹窗、文件选择、耳机回声和实际百炼时延需在设备上另测。
