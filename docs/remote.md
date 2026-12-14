# 手机提交录音

只想试用时，不用启动新服务：将录音传到电脑，在本机「录音」页导入。下文是另一条可选路径：手机直接把录音交给同一台电脑，继续使用系统录音机，无需 root、安装 APK 或新建账号。

## 配置

主应用继续仅供本机访问。另一个独立端口只提供上传页、写入录音和查询单项处理状态，不能浏览、回听、编辑或删除资料。请勿将主应用、开发服务器或数据库对外开放。

1. 安装 FFmpeg。按主 README 准备项目。生成上传密钥：
   ```sh
   node -p "require('node:crypto').randomBytes(32).toString('base64url')"
   ```
2. 在本机 `.env` 设置 `UPLOAD_TOKEN` 为上一步的随机值，`UPLOAD_PORT=3443`。重启服务。只在电脑上测试时访问 `http://127.0.0.1:3443/` 即可。不要将密钥写入 URL、提交到 Git 或放入代理日志。
3. 要从手机访问，任选其一：
   - **局域网 HTTPS**：设置 `UPLOAD_HOST` 为电脑的局域网 IP，`UPLOAD_TLS_CERT`、`UPLOAD_TLS_KEY` 为受信任证书链与私钥的绝对路径。证书需匹配手机访问的域名或 IP；不要忽略证书警告。防火墙仅允许自己的设备访问。非回环地址必须同时配置证书和私钥。
   - **已有 HTTPS 反向代理**：保留默认 `UPLOAD_HOST=127.0.0.1`，由同机代理在独立 HTTPS 域名根路径转发到这个上传端口。保留原始 Host（含非默认端口），禁用请求体预缓存，代理也应限制流量、大小、访问来源；不记录 Authorization、X-Upload-Receipt 或请求体。不要将主应用转发到该域名。
4. 手机打开相应 HTTPS 地址，输入密钥，选择系统录音机导出的文件。仅录到自己时才勾选单人；日常聊天请选择自由聊天。保持网页打开至上传完成，之后可回到电脑核对。未配置本地模型时只保存录音供手动标注。
5. 关闭：删除 `UPLOAD_PORT` 后重启。密钥泄露则更换密钥并重启。上传页不要求保存密钥，也不会将它写入本地存储。

## REST 约定

- `POST /api/recordings`：`Authorization: Bearer <密钥>`，`Content-Type: audio/…` 或 `application/octet-stream`，直接发送原文件，不用 multipart。单次最多 128 MiB、45 分钟，最多两个并发导入。标头 `X-Single-Speaker: 1` 和 `X-Protocol: narrative-60s-v1` 均可省略；标准解释使用 `X-Protocol: explanation-60s-v1`。仅在已核对采集方式时才设置。
- 返回 202（已接收）或 200（同一文件重复上传），内容为 `{id, status, duplicate, receipt}`。失败不自动反复上传。网络中断可重传**同一文件**按内容去重，不支持断点续传；413 检查大小和时长，415 检查格式，429 请稍后重试。
- `GET /api/jobs/:id`：同时带同一 Authorization 和 `X-Upload-Receipt: <本次回执>`，只返回 `{status}`。处理中是 queued 或 processing；完成为 ready，手动标注为 manual，失败为 failed。失败时在电脑上检查模型配置并重试处理，无需重复传文件。
- 回执只在本次服务进程内有效。网页关闭或服务重启不会取消已保存的任务；在电脑上查看进度，或重新提交完全相同的文件再取回执。没有持久化会话、公开目录或批量查询。
