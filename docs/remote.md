# 2C4G VPS 部署

在服务器禁止直接开放应用端口；Bun 始终监听 `127.0.0.1`，由现有 Caddy 或 Nginx 终止 TLS。Caddy 示例在 [deploy/Caddyfile.example](../deploy/Caddyfile.example)，代理需保留原始 `Host`。反向代理上传上限要与应用一致。使用新的数据目录，不覆盖旧实例。

1. 安装 Bun、FFmpeg，将 checkout 放到 `/opt/speaking-lab`，执行 `bun install --frozen-lockfile && bun run build`。
2. 创建无登录的系统用户 `speaking-lab`；将 [systemd unit](../deploy/speaking-lab.service) 放入 `/etc/systemd/system/`。确认 Bun 绝对路径和目录与部署一致。
3. 创建 root 专有的 `/etc/speaking-lab.env`（权限 `0600`），配置公开 HTTPS 源，如 `SPEAKING_PUBLIC_ORIGIN=https://speaking.example.com` 和至少 16 字符的随机 `SPEAKING_PASSWORD`。不能把密码提交到 Git。未启用公网模式时，只能通过本机或 SSH 隧道打开。
4. 配置该域名的 HTTPS 代理。执行 `systemctl daemon-reload && systemctl enable --now speaking-lab`。从外部打开登录页，登录、导入短音频、回听，确认未登录时 API 与媒体不可见。

此配置运行一个轻量服务，不另启 Vite 服务或数据库。限制 1 个 CPU 核和 800 MiB 的最高内存，Cohere 默认关闭；如要跑模型，优先在另一台机器转录。在改动资源上限前，用真实录音验证 VPS 还能维持其他业务。可选文本 LLM 使用 `SPEAKING_LLM_KEY`、`SPEAKING_LLM_MODEL` 和 OpenAI 兼容 `SPEAKING_LLM_BASE_URL`，默认只在手动同意后发出选定文本。

## 备份与恢复

停止服务，从工作目录用有权限的账号运行：

```sh
SPEAKING_DATA_DIR=/var/lib/speaking-lab bun run backup /secure/backups/speaking-2026-12-14
```

工具拒绝运行中的数据目录或已存在的备份目标；备份包括 SQLite 一致快照和整个媒体目录。恢复时先保留当前数据目录，用新目录放回备份中的数据库和媒体，设置 `SPEAKING_DATA_DIR` 指向新目录，修正服务用户权限后重启。检查一条旧录音能回放、训练历史能读，再删除旧目录。备份中也含私人录音和文本，必须单独限制访问，并管理已删除项目的旧备份。
