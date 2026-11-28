# PicGo-Web 实施计划与进度

当前目标是完成 P0。P0.1 至 P0.4 已完成，P0.5 已通过本地预验收，目标环境结果单独记录。P1、P2 详见[技术设计的路线图](../design/technical-spec.md)。

## 里程碑

| 步骤 | 交付 | 完成条件 |
| --- | --- | --- |
| P0.1 工程骨架 | pnpm Workspace、Vue/Vite 页面、Fastify、SQLite、Compose、统一检查命令 | 文档检查、类型检查、测试和构建通过。Fastify 同时提供 `/healthz` 和编译后的网页。Compose 配置可解析。 |
| P0.2 身份认证 | 本地管理员初始化、浏览器会话、独立 Bearer Token 边界 | 重启后账户仍可用。验证正确和错误密码、会话登出、登录限速、跨来源写请求拒绝和生产 Cookie 属性。 |
| P0.3 上传服务 | COS 配置和连接检查、PicGo-Core 适配器、串行上传、临时空间上限、逐文件结果与记录入库 | 使用替身验证混合成功失败、超限、清理、真实对象键及入库失败的定位信息。验证上传适配器发起 HTTPS 请求。 |
| P0.4 上传与历史界面 | 选择、拖拽、粘贴和批量上传，逐文件进度与结果，链接复制、历史查询、图床与系统设置 | 浏览器可完成常规流程。API 客户端可单张、批量上传。前后端行为与接口契约一致。 |
| P0.5 目标环境验收 | Mac mini、OrbStack、COS、受信任的 HTTPS 入口及监控 | 对照[部署与验收清单](../deployment/checklist.md)验证真实 COS 链路、访问链接、重建持久化与备份恢复。 |

## 进度

- [x] 2026-11-27 将现有技术设计、开发规则、实施计划和部署验收串联到 `AGENTS.md`。
- [x] 2026-11-27 P0.1 工程骨架已实现，前后端构建、静态托管、SQLite 健康检查和 OrbStack 镜像运行已验证。
- [x] 2026-11-27 P0.2 管理员初始化和鉴权已实现，验证了 Cookie、同源写请求、Bearer Token、浏览器会话和容器重建后的账户持久化。
- [x] 2026-11-28 P0.3 已实现 COS 配置、连接测试、批量上传与历史 API。测试覆盖受控临时空间、部分失败、入库失败、队列取消、HTTP 断线清理和 COS SDK 的 TLS 请求。
- [x] 2026-11-28 P0.4 已实现浏览器上传、相册、图床和系统设置。浏览器与 Bearer 客户端流程已验证。
- [x] 2026-11-28 P0.5 本地预验收通过，覆盖 Compose 启动、同网段监控探测、重建持久化和备份恢复演练。
- [ ] P0.5 在目标环境验收实际 HTTPS 入口、真实 COS Bucket、图片外链、监控网络和部署数据恢复。

## 决策记录

- 按可运行的增量实施。每次改动先覆盖对应的失败场景，再运行根目录的 `pnpm check`，并把实际结果记入本文。
- P0.1 使用 Node.js 22 内置 `node:sqlite` 管理本地数据库。脚本保留 `--experimental-sqlite`，以覆盖设计要求的 22.12 起始版本。
- P0.2 通过 SQLite 保存会话令牌的摘要。`GET /api/auth/session` 查询浏览器会话，`POST /api/auth/logout` 撤销会话。生产用 `APP_ORIGIN` 声明 HTTPS 访问源，登录和会话写请求由此检查来源。
- P0.3 保留 PicGo v5 配置格式与 Core 调用，由应用注册的上传器通过腾讯 COS SDK 使用 HTTPS 写入。上传批次和配置更新共用串行队列，批次执行前读一次配置并逐文件提交历史。
- P0.3 连接测试采用 `HeadBucket`，实际上传使用 `PutObject`。对象键来自写入参数并独立于展示 URL 保存。
- P0.4 浏览器按文件发送上传请求以提供真实传输进度，每次最多并发两张。自动化客户端可在一个 multipart 请求内提交多个 `files`。默认链接格式存入 SQLite，上传页可临时切换格式。
- P0.5 将浏览器检查和备份恢复检查纳入可复跑脚本。浏览器检查使用本机 Chrome 和隔离的回环端口，恢复检查需要 Node.js 22.16+ 的 SQLite Backup API。
- 实际 COS 配置和访问凭证由部署环境提供。自动检查使用临时数据库与可控输入。
- 计划与进度在仓库内维护，以方便后续接手和版本追踪。[Harness engineering](https://openai.com/index/harness-engineering/) · [ExecPlans 参考](https://developers.openai.com/cookbook/articles/codex_exec_plans)

## 验证记录

| 日期 | 命令或观察 | 结果 |
| --- | --- | --- |
| 2026-11-27 | `pnpm install --offline --frozen-lockfile` | 使用 Node.js 22.23.5 和 pnpm 10.28.2 验证锁文件可用。 |
| 2026-11-27 | `pnpm check` | 文档链接、前后端类型检查、4 项后端测试、构建及编译产物运行检查通过。 |
| 2026-11-27 | Chrome 浏览器联调 | 临时本地实例通过健康状态、错误密码、登录、刷新恢复会话、退出及移动端宽度验证。 |
| 2026-11-27 | `docker compose --env-file .env.example config --quiet` | Compose 配置可解析。 |
| 2026-11-27 | `docker build --tag picgo-web:harness-local .` 与临时容器运行 | OrbStack 构建成功。使用临时挂载目录验证非 root 运行、健康检查、静态页面和生产 Cookie。移除并重建容器后，原管理员仍可登录。 |
| 2026-11-28 | `pnpm check` | 19 项默认后端测试通过，文档链接、类型检查、构建和运行检查通过。 |
| 2026-11-28 | `PICGO_TEST_HTTP=1 PICGO_TEST_TLS=1 pnpm test` | 21 项后端测试全部通过。回环测试验证 HTTP 上传及断线清理，捕获 COS SDK 的 HTTPS `HEAD` 和 `PUT`，并确认不受信任的证书被拒绝。 |
| 2026-11-28 | `docker compose --env-file .env.example config --quiet` 与 OrbStack 镜像重建 | Compose 配置可解析。新增依赖进入镜像后，临时容器可非 root 启动并提供页面、健康检查和登录。重建容器后原账户仍有效。 |
| 2026-11-28 | `PICGO_TEST_HTTP=1 PICGO_TEST_TLS=1 pnpm check` | 随 P0.4 新增设置验证，23 项后端测试全部通过。文档链接、类型检查、打包和应用运行检查通过。 |
| 2026-11-28 | `pnpm check:browser` | Chrome 验证选择、拖放、粘贴、逐文件进度和混合结果，三种格式复制及手动回退、相册搜索与预览、图床配置和设置持久化。Bearer 单张和批量上传通过。 |
| 2026-11-28 | `pnpm check:recovery` | 使用临时 WAL 数据库验证一致性快照，恢复后可登录、读取图床和历史、保留默认格式并再次上传。 |
| 2026-11-28 | OrbStack 隔离 Compose 项目 | 健康检查通过，同网段容器可探测 `/healthz`。容器以非 root 运行，校验了生产 Cookie 和图床凭证脱敏。强制重建后管理员和图床、系统设置均保留。 |

## 发现与待验证事项

- 宿主机默认 Node.js 为 26，应用验证使用临时安装的 Node.js 22。当前版本会输出 SQLite 实验性功能提示，相关测试均通过。
- multipart 解析器在截断请求时可能结束迭代或报告流提前关闭。上传路由检查结束边界，已验证截断批次返回 HTTP `400`、清理临时文件且不写入 COS。
- 当前工作区缺少部署 `.env` 和实际 COS 图床配置。继续 P0.5 需要已可达的受信任 HTTPS 入口、可写测试 Bucket 及目标监控网络。现场步骤见[部署与验收清单](../deployment/checklist.md)。
