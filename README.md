# 像素鱼塘

直接打开 `index.html` 可单机游玩。单机存档留在浏览器中，不会上传到公共鱼塘。

## 启动共享鱼塘

将 `index.html` 和 `server.mjs` 放在同一个目录。使用 Node.js 22.13 或更高版本，推荐 Node.js 24 LTS。服务使用 Node.js 内置的 SQLite，无需安装 npm 包。

```sh
node server.mjs
```

打开 <http://127.0.0.1:3000/>，用另一个浏览器访问同一网址即可验证同步。初始鱼塘为空。画板大小为 42 × 27，鱼头朝左。杀鱼后 5 秒内可按 `⌘ Z` 或 `Ctrl Z` 撤销。

## 服务器部署

- 用一个常驻 Node.js 进程运行服务。所有玩家共享同一鱼塘，任何访客都能画鱼，同时最多容纳 100 条鱼。共享模式下进入杀鱼模式需要密码，退出或 5 分钟后需重新验证。单机模式不受影响。
- 未配置 `POND_KILL_HASH` 时禁止杀鱼。使用下面的命令从标准输入读取密码并生成配置值。建议通过密码管理器生成至少 128 位随机密码，不将明文放进命令行、代码或日志。在服务器上将输出存入仅管理员可读的环境文件，通过 systemd `EnvironmentFile` 加载。更换后重启进程，旧授权会失效。

```sh
read -rs pond_password
printf '%s' "$pond_password" | node --input-type=module -e '
import {randomBytes,scryptSync} from "node:crypto";
import {readFileSync} from "node:fs";
const password = readFileSync(0);
if (!password.length) process.exit(1);
const salt = randomBytes(16);
const hash = scryptSync(password,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
console.log(`POND_KILL_HASH=${salt.toString("hex")}:${hash.toString("hex")}`);'
unset pond_password
```

- 公网只通过 HTTPS 提供服务。Node 仅从回环代理读取 `X-Real-IP`，代理必须覆盖此头。直连 Nginx 时使用 `$remote_addr`。仅允许 Cloudflare 回源且已验证来源时，使用 `$http_cf_connecting_ip`。同一 IP 在 60 秒内输错 5 次后会暂时限流，成功后清零。全站同时最多校验 2 个密码。
- `HOST` 默认为 `127.0.0.1`，`PORT` 默认为 `3000`。在容器内可设置 `HOST=0.0.0.0` 并映射端口。
- `POND_DB` 默认为脚本旁的 `pond.sqlite`。部署时可设置为持久卷上的文件路径，提前创建可写目录。备份时停服复制该文件，更新代码时保留数据库。
- 将独立域名的根路径和 `/api/` 一起代理到该进程。`/api/pond` 使用 SSE 实时推送，需关闭代理缓冲。以下配置可放进已有的 Nginx HTTPS `server` 块。

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header X-Real-IP $remote_addr;
    proxy_buffering off;
    proxy_read_timeout 90s;
}
```
