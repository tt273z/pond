# 发布边界

只发布 `index.html` 和 `server.mjs` 到 `/srv/pixel-pond`，Node 24，重启 `pixel-pond.service`。不要覆盖 `/var/lib/pixel-pond/pond.sqlite` 或 `/etc/pixel-pond.env`。后者由管理员以 0600 单独配置 `POND_KILL_HASH`，生成方法见上级 README。服务通过 `StateDirectory` 管理数据库目录。

Nginx 模板用于直连部署（`http` 作用域，端口 3031），替换示例域名和证书后先执行 `nginx -t`。线上站点经 Cloudflare 回源，不要直接替换原配置；如迁移，先限制可信回源网段并配置 real_ip，再按真实来源地址做限流。不能信任任意客户端传入的 IP 头。

发布前运行 `npm run check`；发布后检查首页和 `/api/pond` 的首个 SSE 事件，不能只看进程状态。回滚时切回上一对前端、后端文件，不回滚存档。不要把 `deploy/`、`.git/`、数据库或密钥暴露到站点根目录。
