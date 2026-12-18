# 发布边界

`Checkout → Test → Build → Deploy → Health Check`。使用 Node 24，`Test` 检查 Node 语法，`Build` 通过内存数据库验证包内首页和 SSE 快照，再归档压缩包和 SHA-256。后两步释放构建节点后调用受保护的 `/production/stage-artifact`，仅允许从本次上游构建复制文件。

多分支任务使用 GitHub 来源，只发现 `master` 及 `feature/*`、`fix/*`、`refactor/*`、`hotfix/*` 单层可信分支。跳过 PR、fork 和 `develop`。只允许 master 的 Webhook 自动构建，不启用轮询或索引构建。

- **上线**：`master` 收到 push（包括合并 PR）或所有者在分支任务点 `Build Now`，测试通过后自动发布，无二次确认。受保护任务校验触发来源、分支最新提交、归档名称和摘要。`release` 上传、备份、切换、重启并在自检失败时回滚；`live` 复核线上摘要、服务和 HTTP/SSE。断线时先查 `journalctl -u pond-publish.service` 和线上 `.release-sha256`，不要盲目重发。
- **预检**：Replay 只允许 `preflight` 和 `health`，不激活。变更服务端管理脚本后需管理员单独安装；不从分支包中读取生产密钥或执行发布脚本。分支必须可信，Jenkins 文件夹不提供系统级隔离。

管理员审核后将 `deploy/release.py` 独立安装到 `/usr/local/lib/pond/release.py`，不从业务包运行管理脚本。`preflight` 仅核验摘要、包结构、目录交换支持和现役服务；`release` 在替换前把旧代码及 SQLite 一致性快照保存到 `/var/backups/pond`，使用 GNU mv 的 `--exchange` 原子交换目录。失败则换回旧代码并重启，保留最新游戏存档。管理员需要手动回滚时执行 `python3 -I /usr/local/lib/pond/release.py restore <Previous version>`。备份含玩家数据，限制访问并管理保留期。

只发布 `index.html` 和 `server.mjs` 到 `/srv/pixel-pond`，Node 24，重启 `pixel-pond.service`。不要覆盖 `/var/lib/pixel-pond/pond.sqlite` 或 `/etc/pixel-pond.env`。后者由管理员以 0600 单独配置 `POND_KILL_HASH`，生成方法见上级 README。服务通过 `StateDirectory` 管理数据库目录。

Nginx 模板用于直连部署（`http` 作用域，端口 3031），替换示例域名和证书后先执行 `nginx -t`。线上站点经 Cloudflare 回源，不要直接替换原配置；如迁移，先限制可信回源网段并配置 real_ip，再按真实来源地址做限流。不能信任任意客户端传入的 IP 头。

发布前运行 `npm run check`；发布后检查首页和 `/api/pond` 的首个 SSE 事件，不能只看进程状态。回滚时切回上一对前端、后端文件，不回滚存档。不要把 `deploy/`、`.git/`、数据库或密钥暴露到站点根目录。
