# PicGo-Web 开发规则

## 模块与上传流程

- 路由通过上传服务调用 `apps/server/src/adapters/picgo.ts`。适配器集中处理 PicGo-Core 初始化、配置版本差异和结果转换。前后端共用的接口类型放在 `packages/shared/`。
- 上传接受 PNG、JPEG、WebP 和 GIF，按实际文件签名、大小、数量和像素数校验。使用服务端生成的唯一文件名流式写入临时区，限制队列长度与所有在途批次的总临时空间。处理完成、拒绝、超时或失败时都要清理临时文件。
- Core 上传串行执行，图床配置更新与上传共用同一执行边界。保存成功后再切换生效配置，导入旧配置时只读取所需的 COS 字段。
- 上传成功的文件逐个写入 SQLite，`object_key` 保存 COS 的实际对象键。COS 写入成功而入库失败时，返回可定位的文件级错误，并保留可供核对的 Bucket、对象键和请求 ID。

## 接口契约

- `POST /api/upload` 接收 multipart 的 `files` 字段。已处理的批次返回 HTTP `200` 和逐文件结果，顶层 `success` 表示整批全部成功。未进入文件处理的请求按原因返回相应的 HTTP 错误。客户端从成功项读取 `url`。
- PicGo 兼容上传入口只接收客户端传来的 multipart 文件字节，复用原生接口的鉴权、校验、队列和历史记录逻辑。
- `/healthz` 只报告服务和本地数据库的就绪状态。P1 的 `DELETE /api/images/:id` 只删除本地记录，远端删除走独立的对象管理能力。

## 鉴权与凭证

- 浏览器使用单管理员会话，自动化客户端使用 `Authorization: Bearer <token>`。登录限速，生产 Cookie 使用 `HttpOnly`、`Secure` 和 `SameSite`。使用会话鉴权的写操作校验来源并实施 CSRF 防护。
- 图床配置接口只返回脱敏状态，空白密钥输入保留原值。日志对 Token、Cookie、COS 密钥和签名 URL 脱敏。
- 服务面向可信内网或 VPN。日常登录和携带 Token 的请求使用受信任的 HTTPS 入口，服务端使用经验证的 HTTPS 链路向 COS 上传。

## Git 与依赖管理

- 首次暂存前添加 `.gitignore`，排除 `data/`、真实 `.env` 和本地环境覆盖文件、数据库及其 `-wal`、`-shm` 文件、日志、备份、`node_modules/` 和本地构建产物。在 `.dockerignore` 中排除 `data/` 和真实环境文件。
- 跟踪源码、项目文档、Workspace 和部署配置、`pnpm-lock.yaml`，以及仅含占位值的 `.env.example`。依赖版本通过锁文件固定，发布构建使用 `pnpm install --frozen-lockfile`。
- 提交前检查暂存区，只纳入预期改动与安全的示例配置。按可独立审阅的改动组织提交。

完整的接口字段、部署参数和备份方式见[技术设计](../design/technical-spec.md)。
