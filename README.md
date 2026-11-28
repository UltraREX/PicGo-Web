# PicGo-Web

PicGo-Web 是为 Mac mini Homelab 设计的单用户自托管图片服务。登录后可在浏览器配置 COS、上传图片、复制外链和浏览相册。自动化客户端可使用 Bearer Token 调用上传 API。项目状态见[实施计划与进度](Doc/development/implementation-plan.md)。

## 本地开发

使用 Node.js 22.12+ 的 22.x 版本和 pnpm 10.28.2。首次安装依赖后，运行根目录的统一检查。

```sh
pnpm install --frozen-lockfile
pnpm check
```

在允许访问回环端口且装有 OpenSSL 的环境下，可复现 HTTP 断线清理和 COS SDK 的 TLS 校验。

```sh
PICGO_TEST_HTTP=1 PICGO_TEST_TLS=1 pnpm test
```

运行 `pnpm build` 后，可用本机 Chrome 复跑浏览器流程。若 Chrome 装在自定义路径，设置 `CHROME_EXECUTABLE`。备份恢复演练需要 Node.js 22.16 或更新的 22.x 版本。

```sh
pnpm check:browser
pnpm check:recovery
```

初始化本地管理员。`pnpm check` 已编译管理员命令，密码至少 12 个字符。

```sh
printf '管理员密码（至少 12 个字符） '
IFS= read -rs picgo_admin_password
printf '\n'
printf '%s\n' "$picgo_admin_password" | ADMIN_USERNAME=admin pnpm admin:init
unset picgo_admin_password
```

启动开发服务，打开 `http://127.0.0.1:5173` 登录。Vite 把 API 请求反代至 `127.0.0.1:3000`。

```sh
export APP_ORIGIN=http://127.0.0.1:5173
export API_TOKEN="$(openssl rand -hex 32)"
export SESSION_SECRET="$(openssl rand -hex 32)"
pnpm dev
```

直接运行已构建的应用时，使用 `APP_ORIGIN=http://127.0.0.1:3000 pnpm start`。健康端点为 `GET /healthz`，数据库默认保存在 `data/database/picgo-web.db`。

## 容器运行

首次部署时，复制 `.env.example` 为 `.env`。在 `APP_ORIGIN` 填入受信任 HTTPS 入口的协议、主机和端口，并分别生成 API Token 和会话密钥。应用默认在宿主机 `127.0.0.1:18100` 提供服务，`./data` 需允许容器内非 root 用户写入。

```sh
docker compose config --quiet
mkdir -p data
docker compose build
printf '管理员密码（至少 12 个字符） '
IFS= read -rs picgo_admin_password
printf '\n'
printf '%s\n' "$picgo_admin_password" | docker compose run --rm -T -e ADMIN_USERNAME=admin picgo-web pnpm admin:init
unset picgo_admin_password
docker compose up -d
docker compose ps
```

Homepage 默认探测 `APP_ORIGIN` 下的 `/healthz`。如果监控容器从其他地址访问服务，在 `.env` 设置 `PICGO_MONITOR_URL`。目标环境检查见[部署与验收清单](Doc/deployment/checklist.md)和[备份与恢复](Doc/deployment/backup-restore.md)。

## 浏览器使用

登录后先在「图床配置」保存 COS 参数并测试已保存的配置。在「图片上传」选择、拖放或粘贴图片，可切换 URL、Markdown 和 HTML 格式并复制结果。「图片管理」支持按文件名搜索、查看详情和预览。在「系统设置」可保存默认复制格式。

## COS 配置与上传 API

可把现有 PicGo v5 图床配置放入 `data/picgo/config.json`，也可通过 `PUT /api/storage` 提交配置。用 `POST /api/storage/test` 检查 Bucket 可访问性。运行中的 API 只返回密钥设置状态。字段和 CAM 权限见[技术设计](Doc/design/technical-spec.md#7-http-api)。

将 `PICGO_URL` 设为服务的 HTTPS 入口，将 `PICGO_API_TOKEN` 设为部署时生成的 Token。`cos-config.json` 是本机保存的配置文件，放在项目目录之外。

```sh
curl --fail-with-body -X PUT "$PICGO_URL/api/storage" \
  -H "Authorization: Bearer $PICGO_API_TOKEN" -H 'Content-Type: application/json' \
  --data-binary @/path/to/cos-config.json
curl --fail-with-body -X POST "$PICGO_URL/api/storage/test" \
  -H "Authorization: Bearer $PICGO_API_TOKEN"
curl --fail-with-body "$PICGO_URL/api/upload" \
  -H "Authorization: Bearer $PICGO_API_TOKEN" -F 'files=@screenshot.png'
```

已处理的批次返回 HTTP `200` 和逐文件结果。客户端可从成功项读取 `url`、`markdown` 或 `html`。使用 `GET /api/images?q=screenshot` 搜索上传记录。
