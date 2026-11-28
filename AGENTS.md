# PicGo-Web 项目指南

PicGo-Web 是面向单用户 Homelab 的自托管图片上传服务。浏览器用于上传图片、复制链接和检索历史，n8n、iOS 快捷指令等客户端通过 HTTP API 上传。当前实现进度记录在实施计划中。

## 技术概览

- 前端采用 Vue 3、Vite 和 Naive UI。后端采用 Fastify、TypeScript 和 Node.js 22 LTS，由 Fastify 同时提供静态页面和 REST API。
- Fastify 在同一进程内调用 PicGo-Core SDK，由应用注册的上传器使用腾讯 COS SDK 发出 HTTPS 请求。SQLite 保存业务数据，PicGo 原生 JSON 保存图床配置，腾讯云 COS 保存图片对象。
- 项目使用 pnpm Workspace 管理 `apps/web/` 和 `apps/server/`，在 Mac mini 的 OrbStack 上通过 Docker Compose 运行单容器。前后端共享类型计划放在 `packages/shared/`。

## 按任务查阅

| 任务 | 入口 |
| --- | --- |
| 开始或继续实施，核对当前步骤和验证结果 | [实施计划与进度](Doc/development/implementation-plan.md) |
| 查询技术选型、目录职责、接口契约、部署参数或开发路线图 | [技术设计](Doc/design/technical-spec.md) |
| 修改上传、存储、鉴权或依赖，或准备 Git 提交 | 先查阅[开发规则](Doc/development/rules.md) |
| 在目标环境验证部署、功能或发布产物 | 使用[部署与验收清单](Doc/deployment/checklist.md)记录结果 |

接口、配置或部署行为变化时，同步更新受影响的设计、规则和验收条目。

完成步骤时运行 `pnpm check`，并在实施计划记录可复验的结果。部署环境相关的检查按验收清单单独记录。
