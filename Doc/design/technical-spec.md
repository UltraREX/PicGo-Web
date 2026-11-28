# Homelab PicGo-Web 技术设计

## 1. 背景与目标

在 Mac mini 上通过 OrbStack 和 Docker Compose 运行一套 PicGo-Web。Windows、macOS、iPad 和 iPhone 可通过浏览器上传图片，n8n、iOS 快捷指令和其他应用可通过 HTTP API 上传。PicGo-Core 负责图片上传，腾讯云 COS 存放图片并提供访问链接。

- 在服务端集中维护图床配置、插件和访问凭证。客户端使用 Web 会话或 API Token。
- 以单用户自托管为起点，同时提供网页和独立 API。
- 容器升级和重建后保留图床配置、上传记录及系统设置。
- 后续支持图片处理、多图床和远端对象管理。

## 2. 系统架构

```mermaid
flowchart LR
    Browser["浏览器 · 桌面与移动设备"]
    Automation["n8n · iOS 快捷指令 · 其他 API 客户端"]
    Ops["Homepage · Uptime Kuma · Dozzle · Beszel"]
    COS["腾讯云 COS · 可选自定义域名或 CDN"]
    subgraph Host["Mac mini · OrbStack"]
        Port["宿主机端口 18100"]
        subgraph Container["单个 PicGo-Web 容器 · 端口 3000"]
            Web["Vue 3 静态前端 · 上传 · 相册 · 设置"]
            API["Fastify · 静态文件 · REST API · 鉴权 · 上传队列"]
            Core["PicGo-Core SDK · 图片处理 · 插件 · 上传"]
        end
        Data[("持久化 ./data · SQLite 与 Core 配置")]
    end
    Browser -->|HTTPS| Port
    Automation -->|HTTP API| Port
    Ops -.->|健康检查| Port
    Port --> API
    API -->|提供静态文件| Web
    API -->|串行调用| Core
    API -->|读写业务数据与图床配置| Data
    Core -->|通过 COS SDK 使用 HTTPS 上传| COS
```

HTTPS 可由现有受信任的入口终止，再转发到服务。端口 `18100` 是建议值，部署前检查占用。

| Core 集成方式 | 优点 | 代价 |
| --- | --- | --- |
| Web 后端调用 Core CLI | 接入简单 | 每次调用产生子进程 |
| Web 后端调用 Core HTTP Server | 生命周期独立 | 多一个服务入口和一段通信链路 |
| **Web 后端嵌入 Core SDK** | 可直接调用上传、转换和生命周期钩子，便于统一处理结果 | 需要维护一层 TypeScript 适配器 |

采用 SDK 方案。`picgo` 作为后端生产依赖，与 Fastify 同进程运行。Fastify 同时服务前端静态资源和 REST API，一个镜像、一个宿主机端口和一个持久化根目录即可部署。[PicGo-Core 源码与安装要求](https://github.com/PicGo/PicGo-Core) · [Node.js 集成](https://docs.picgo.app/zh/core/guide/use-in-node)

## 3. 技术选型

| 模块 | 选型 |
| --- | --- |
| 前端 | Vue 3、Vite、Naive UI，按需引入 Pinia |
| 后端 | Fastify、TypeScript、Node.js 22 LTS（22.12 或更新的 22.x 补丁版） |
| 上传引擎 | PicGo-Core SDK 3.1.0，应用注册受信任的腾讯 COS 上传器，使用 COS Node.js SDK 发送 HTTPS 请求 |
| 数据 | SQLite 保存业务数据，PicGo 原生 JSON 保存图床配置，图片存放在腾讯云 COS |
| 图片处理 | Sharp（可选，P1） |
| 工程与部署 | pnpm Workspace、Docker Compose、OrbStack |
| 发布 | GitHub Actions 和 GHCR，目标平台 ARM64、AMD64 |
| 开源 | 拟采用 MIT，仓库名建议为 `UltraREX/picgo-web` |

MVP 由 Fastify 直接托管 Vite 构建产物，因此单容器即可运行。在锁文件中固定 SDK 和其他依赖的版本。[PicGo-Core 的 Node.js 版本要求](https://github.com/PicGo/PicGo-Core#installation)

## 4. 界面与功能

### 页面结构

| 导航 | 页面内容 |
| --- | --- |
| 图片上传 | 显示当前图床「腾讯云 COS」。点击选择、拖拽或按 `Ctrl/⌘ + V` 粘贴图片。接受 PNG、JPEG、WebP、GIF。展示逐文件上传进度、结果和最近上传记录。可切换 URL、Markdown、HTML 三种复制格式。 |
| 图片管理 | 浏览缩略图、搜索上传记录、查看详情并复制链接。分页、标签和删除在 P1 增加。 |
| 图床配置 | 保存 COS 配置并测试连接。表单只显示脱敏凭证状态。 |
| 插件管理 | P2 提供插件的安装、启用与卸载入口。 |
| 系统设置 | 管理默认链接格式等用户偏好。界面显示服务健康状态。 |

### 功能优先级

| 优先级 | 模块 | 功能 |
| --- | --- | --- |
| P0 | 图片上传 | 点击、拖拽、剪贴板粘贴 |
| P0 | 批量上传 | 多文件选择、逐文件进度与结果 |
| P0 | 链接生成 | URL、Markdown、HTML |
| P0 | 图床配置 | 腾讯云 COS 配置与连接测试 |
| P0 | 身份认证 | 单用户登录和 API Token |
| P0 | 上传历史 | 图片预览、搜索和复制链接 |
| P0 | HTTP API | n8n、快捷指令等第三方应用接入 |
| P1 | 图片重命名 | UUID、日期、原始名称等命名策略，保留防冲突机制 |
| P1 | 图片处理 | 压缩、WebP 转换 |
| P1 | 图片管理 | 删除、分页、标签 |
| P1 | 多图床 | 多个 Bucket、多种图床 |
| P1 | PWA | 添加到手机主屏幕 |
| P2 | 插件管理 | 安装、启用和卸载受信任插件 |
| P2 | 远端同步 | 同步 COS 既有图片 |
| P2 | 数据统计 | 上传量、存储量和流量 |

## 5. 项目目录

```text
picgo-web/
├── apps/
│   ├── web/
│   │   ├── src/
│   │   │   ├── components/
│   │   │   ├── views/
│   │   │   │   ├── Upload.vue
│   │   │   │   ├── Gallery.vue
│   │   │   │   ├── Storage.vue
│   │   │   │   └── Settings.vue
│   │   │   ├── stores/
│   │   │   └── api/
│   │   └── package.json
│   └── server/
│       ├── src/
│       │   ├── routes/
│       │   ├── services/
│       │   │   ├── upload.ts
│       │   │   ├── gallery.ts
│       │   │   └── storage.ts
│       │   ├── adapters/
│       │   │   └── picgo.ts
│       │   ├── middleware/
│       │   ├── database/
│       │   └── index.ts
│       └── package.json
├── packages/
│   └── shared/             # 前后端共享类型
├── Doc/
│   ├── design/
│   │   └── technical-spec.md
│   ├── development/
│   │   ├── implementation-plan.md
│   │   └── rules.md
│   └── deployment/
│       ├── backup-restore.md
│       └── checklist.md
├── data/                   # 本地持久化，排除在 Git 和构建上下文之外
├── AGENTS.md
├── Dockerfile
├── compose.yaml
├── .dockerignore
├── .env.example
├── .gitignore
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── package.json
└── README.md
```

## 6. 核心实现

### PicGo-Core 适配器

路由通过上传服务访问 PicGo-Core 适配器。适配器向 Core 提供服务端生成的临时路径，并在 Core 中注册应用自带的上传器。上传器调用腾讯 COS SDK 写入对象并返回实际对象键和展示链接。Core 使用应用生成的独立配置，持久化配置由服务读取后按白名单提取 COS 字段。

[PicGo-Core SDK 初始化与上传示例](https://docs.picgo.app/zh/core/guide/use-in-node#使用自定义配置文件) · [SDK API 参考](https://docs.picgo.app/zh/core/api/)

### 腾讯云 COS 配置

部署路径为 `/data/picgo/config.json`。MVP 兼容 PicGo 原生配置格式，可迁移既有 COS 配置。v5 的 `bucket` 填完整的 `桶名-APPID`，`appId` 填相同的 APPID，`area` 按实际地域填写。自定义域名可用时再设置含 `https://` 的 `customUrl`。

```json
{
  "picBed": {
    "current": "tcyun",
    "uploader": "tcyun",
    "tcyun": {
      "secretId": "YOUR_SECRET_ID",
      "secretKey": "YOUR_SECRET_KEY",
      "bucket": "homelab-images-1250000000",
      "appId": "1250000000",
      "area": "ap-shanghai",
      "path": "images/",
      "customUrl": "",
      "version": "v5"
    }
  },
  "picgoPlugins": {}
}
```

配置更新与上传使用同一串行执行边界。保存成功后再切换生效配置。导入旧配置时只导入所需的 COS 字段，避免加载来源不明的插件。[PicGo-Core 配置文件](https://docs.picgo.app/zh/core/guide/config#picbed-tcyun) · [腾讯云 COS 的 PicGo 配置说明](https://docs.picgo.app/zh/gui/guide/config#腾讯云cos)

PicGo-Core 3.1.0 的内置 v5 上传器通过 HTTP 发送 `PUT`。应用注册的上传器通过腾讯云 COS Node.js SDK 强制使用 HTTPS 并校验证书。`customUrl` 用于生成展示链接，上传目标由 Bucket 和地域确定。上线前仍需验证实际 COS 写入和链接访问。[PicGo-Core v3.1.0 上传器源码](https://github.com/PicGo/PicGo-Core/blob/v3.1.0/src/plugins/uploader/tcyun.ts#L83-L97) · [腾讯云 COS Node.js SDK](https://cloud.tencent.com/document/product/436/8629)

固定外链需要稳定的图片访问策略。私有桶需要认证或有时效的预签名 URL。若要在网页或 Markdown 中长期内嵌，配置专用 HTTPS 图片域名并实测预览，因为 COS 默认域名在部分情形下会触发下载。[COS 预签名 URL](https://cloud.tencent.com/document/product/436/68284) · [COS 默认域名限制](https://cloud.tencent.com/document/faq/436/102489)

### 上传与记录流程

```mermaid
sequenceDiagram
    participant Client as 浏览器或 API 客户端
    participant API as Fastify 上传服务
    participant Temp as 临时文件
    participant Core as 串行队列与 PicGo-Core
    participant COS as 腾讯云 COS
    participant DB as SQLite

    Client->>API: 上传 multipart files
    API->>API: 鉴权，检查大小、数量和实际类型
    API->>Temp: 流式写入并使用唯一文件名
    loop 每个通过校验的文件
        API->>Core: 使用当前图床配置上传
        Core->>COS: 写入对象
        alt 上传成功
            COS-->>Core: 成功
            Core-->>API: 图片 URL 和元数据
            API->>DB: 保存上传记录
        else 上传失败
            Core-->>API: 返回文件级错误
        end
        API->>Temp: 清理已处理文件
    end
    API-->>Client: 返回逐文件结果和可复制链接
```

- 每次只执行一个 Core 上传。请求拒绝、队列超时或处理失败时同样清理临时文件。服务重启后，COS 保留已上传图片，Mac mini 只持久化配置和元数据。
- `object_key` 记录 COS 中的实际对象键。按锁定版本的上传器行为保存实际键，并在涉及远端删除或同步前核对。自定义域名、CDN 或 URL 编码可能改变展示地址。
- COS 与 SQLite 各自提交。若对象已写入而记录入库失败，保留可人工核对的 Bucket、对象键和请求 ID，并返回可定位的失败状态。批量任务逐文件提交记录。
- 远端浏览、删除和同步由后续的 `StorageAdapter` 使用腾讯云 COS SDK 实现。

```sql
CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    original_name TEXT NOT NULL,
    file_name TEXT NOT NULL,
    url TEXT NOT NULL,
    uploader TEXT NOT NULL,
    bucket TEXT,
    object_key TEXT,
    mime_type TEXT,
    size INTEGER,
    width INTEGER,
    height INTEGER,
    sha256 TEXT,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

## 7. HTTP API

浏览器使用登录会话，自动化客户端使用 `Authorization: Bearer <token>`。`/healthz` 只返回服务就绪状态，供本地健康检查使用。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/healthz` | 检查服务及本地数据库就绪状态 |
| POST | `/api/auth/login` | 校验单用户账号并建立会话 |
| GET | `/api/auth/session` | 检查浏览器是否具有有效会话 |
| POST | `/api/auth/logout` | 结束当前浏览器会话 |
| POST | `/api/upload` | 上传一个或多个图片文件，表单字段为 `files` |
| GET | `/api/images` | 列出最近 100 条上传记录，按可选 `q` 搜索文件名 |
| GET | `/api/images/:id` | 获取图片详情 |
| DELETE | `/api/images/:id` | P1，删除本地记录。远端删除通过独立对象管理能力实现。 |
| GET | `/api/storage` | 读取脱敏的图床配置 |
| PUT | `/api/storage` | 更新图床配置 |
| POST | `/api/storage/test` | 通过 `HeadBucket` 检查存储桶和访问权限 |
| GET | `/api/settings` | 读取默认链接格式，未设置时返回 `url` |
| PUT | `/api/settings` | 更新 `linkFormat`，可用值为 `url`、`markdown`、`html` |

### 上传示例

```bash
curl -X POST https://picgo.example.com/api/upload \
  -H "Authorization: Bearer ${PICGO_API_TOKEN}" \
  -F "files=@screenshot.png"
```

```json
{
  "success": true,
  "data": [
    {
      "success": true,
      "id": "img_001",
      "fileName": "screenshot.png",
      "url": "https://img.example.com/images/screenshot.png",
      "markdown": "![](https://img.example.com/images/screenshot.png)",
      "size": 102400
    }
  ]
}
```

已处理的批次使用 HTTP `200` 返回逐文件记录。顶层 `success` 表示整批全部成功。失败项返回原文件名、`success: false`、错误码和消息。COS 写入成功但上传记录保存失败时，失败项还包含 `requestId`，可用于查找日志中的 Bucket 和实际对象键。请求在解析或排队阶段被拒绝时，按原因使用 `400`、`401`、`409`、`413` 或 `429` 等状态。

`PUT /api/storage` 接收 JSON 字段 `bucket`、`appId`、`area`、`path`、`customUrl`、`secretId` 和 `secretKey`。Bucket、APPID 和地域必填，首次配置也需要两项密钥。更新时留空的密钥保留原值，省略 `path` 或 `customUrl` 会清空该项。路径按对象目录前缀使用，可省略结尾的 `/`。连接测试需要目标 Bucket 的 `cos:HeadBucket` 权限，上传另需目标对象路径下的 `cos:PutObject` 权限。[腾讯云存储桶操作](https://cloud.tencent.com/document/product/436/36118) · [腾讯云上传对象](https://cloud.tencent.com/document/product/436/64980)

### PicGo 生态兼容接口

在 Web 后端单独提供兼容入口，并复用相同的鉴权、校验、队列和历史记录逻辑。

| 方法与路径 | 兼容约定 |
| --- | --- |
| `POST /heartbeat` | 返回 `{"success":true,"result":"alive"}`，只暴露存活状态。 |
| `POST /upload` | 接收 multipart 的 `files` 字段，接受 Bearer Token，可为实际需要的客户端支持 `X-PicGo-Secret` 请求头。成功时返回 `{"success":true,"result":["https://img.example.com/images/screenshot.png"]}`。 |

此接口仅接受客户端传来的文件字节。服务器本地路径、服务器剪贴板、URL 查询参数传密钥均禁用。依赖桌面剪贴板或本地路径的 PicGo 客户端需要改用 multipart 或原生 API。按目标客户端版本验证兼容范围，尤其是采用新版 Core `items` 响应或单次上传配置参数的客户端。[PicGo-Core HTTP Server 协议](https://docs.picgo.app/core/guide/commands)

## 8. Docker Compose 部署

### 数据目录

将 `picgo-web/` 放在现有 Homelab 服务目录中，与 `homepage/`、`uptime-kuma/`、`beszel/`、`n8n/`、`bark/`、`diun/` 等服务并列。

```text
Homelab/picgo-web/
├── compose.yaml
├── .env
└── data/
    ├── picgo/
    │   └── config.json
    ├── database/
    │   └── picgo-web.db
    └── logs/               # 仅在启用文件日志时创建
```

### `compose.yaml`

以下是自研项目完成后的部署配置。`build.context: .` 指向包含 Dockerfile 的源码目录。构建不依赖已发布镜像。

```yaml
services:
  picgo-web:
    container_name: picgo-web
    build:
      context: .
      dockerfile: Dockerfile
    restart: unless-stopped
    init: true
    ports:
      - "${PICGO_BIND_IP:-127.0.0.1}:18100:3000"
    environment:
      TZ: Asia/Shanghai
      NODE_ENV: production
      HOST: 0.0.0.0
      PORT: "3000"
      DATA_DIR: /data
      PICGO_CONFIG_PATH: /data/picgo/config.json
      MAX_UPLOAD_SIZE_MB: "20"
      MAX_UPLOAD_FILES: "10"
      MAX_UPLOAD_TEMP_MB: "200"
      MAX_UPLOAD_PIXELS: "40000000"
      APP_ORIGIN: ${APP_ORIGIN:?set the HTTPS origin}
      API_TOKEN: ${PICGO_API_TOKEN:?required}
      SESSION_SECRET: ${SESSION_SECRET:?required}
    volumes:
      - ./data:/data
    tmpfs:
      - /tmp:size=256m
    mem_limit: 512m
    cpus: 1.0
    security_opt:
      - no-new-privileges:true
    healthcheck:
      test:
        - CMD
        - node
        - -e
        - "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
    labels:
      homepage.group: "工具服务"
      homepage.name: "PicGo Web"
      homepage.icon: "mdi-image-multiple"
      homepage.href: "${APP_ORIGIN:?set the HTTPS origin}"
      homepage.description: "图片上传与图床管理"
      homepage.siteMonitor: "${PICGO_MONITOR_URL:-${APP_ORIGIN}/healthz}"
      homepage.weight: "10"
```

### `.env`

`APP_ORIGIN` 填浏览器访问的 HTTPS 入口。使用宿主机上的 HTTPS 入口时，可将 `PICGO_BIND_IP` 留在 `127.0.0.1`。Homepage 默认探测 `${APP_ORIGIN}/healthz`，可通过 `PICGO_MONITOR_URL` 指定监控容器可达的地址。使用共享 Docker 网络时可填 `http://picgo-web:3000/healthz`。绑定特定 LAN 地址时，先从监控和 n8n 容器验证 `host.docker.internal` 是否能访问对应端口。需要时改用 Mac mini 的内网 IP 或共享网络。[OrbStack 端口发布与宿主机访问](https://docs.orbstack.dev/docker/network) · [Homepage Docker 标签](https://gethomepage.dev/configs/docker/)

```dotenv
PICGO_BIND_IP=127.0.0.1
APP_ORIGIN=https://picgo.example.com
PICGO_API_TOKEN=YOUR_RANDOM_TOKEN
SESSION_SECRET=YOUR_RANDOM_SECRET
```

分别执行 `openssl rand -hex 32` 生成 API Token 和会话密钥，再执行 `chmod 600 .env`。这些环境变量由自研 PicGo-Web 实现。图床凭证保存在 Core 配置中。部署时通过本地初始化命令建立管理员账号，数据库只保存密码哈希，服务应在初始化完成后开放登录。

### Dockerfile 构建思路

```mermaid
flowchart TD
    Base["Node.js 22 构建阶段"] --> Install["pnpm install --frozen-lockfile"]
    Install --> Web["构建 Vue 3 静态文件"]
    Install --> Server["编译 TypeScript 后端和共享包"]
    Web --> Image["Node.js 22 运行镜像"]
    Server --> Image
    Install -->|生产依赖| Image
    Image --> Run["非 root 运行 Fastify 与 PicGo-Core · 端口 3000"]
```

SQLite 原生扩展和可选的 Sharp 应在目标 Linux 架构和与运行镜像相容的环境中安装。运行用户必须对 `./data` 对应目录有写权限。`/tmp` 的 256 MB 会占用运行内存预算。应用默认将所有在途批次的临时空间限制为 200 MiB，单批最多 10 张、每张最多 20 MiB 和 4,000 万像素，为图片处理和运行时保留空间。

### 启动与验证

在源码和初始化配置就绪后，确认宿主机 `18100` 未被占用，执行以下命令。

```bash
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs -f picgo-web
```

从实际使用的入口访问 `/healthz`，再完成登录、上传一张小图片、打开 COS 链接、核对上传历史和容器重建后的数据。内网直连地址形如 `http://192.168.2.20:18100`，日常登录和携带 Token 的请求使用受信任的 HTTPS 入口。

## 9. 现有 Homelab 服务集成

| 服务 | 接入方式 |
| --- | --- |
| Homepage | 配置 Docker 连接后，通过 Compose 标签发现 PicGo-Web，分到「工具服务」。`siteMonitor` 发送无认证的 HEAD 请求，失败时尝试 GET。浏览器入口和探测地址可分别配置。 [Homepage 探测说明](https://gethomepage.dev/configs/services/#site-monitor) |
| Uptime Kuma | 以 HTTP GET 监控 `/healthz`，异常通过 Bark 通知。监控地址需从 Kuma 所在网络可达。 |
| Dozzle | 查看 API、PicGo-Core 上传流程和异常的容器日志。以结构化标准输出为主。 |
| Beszel | 观察容器 CPU 和内存用量，调整资源限制。 |
| Portainer | 查看容器状态、重启和重新部署。 |
| DIUN | GitHub Actions 发布 GHCR 镜像后，纳入新镜像版本通知。 |

Homepage 与 n8n 等服务处于不同 Docker 网络时，服务名只能在共享网络内使用。`host.docker.internal` 可经 Mac mini 的已发布端口访问，使用前按实际监听地址验证可达性。[OrbStack 容器网络](https://docs.orbstack.dev/docker/network)

## 10. 使用场景

### 电脑浏览器

截图后按 `Ctrl/⌘ + V` 粘贴，上传后复制 Markdown 链接。HTTPS 下可在浏览器允许时尝试自动复制，保留显式复制按钮和可手动选中的链接文本。用户主动触发的 `paste` 事件用于接收粘贴内容。`navigator.clipboard` 通常还要求安全上下文和用户操作。[MDN Clipboard API](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API)

### iPhone 快捷指令

```mermaid
flowchart LR
    Photos["相册分享"] --> Shortcut["iOS 快捷指令"]
    Shortcut -->|multipart files + Bearer Token| API["PicGo-Web 上传接口"]
    API -->|上传| COS["腾讯云 COS"]
    COS -->|对象上传结果| API
    API -->|图片链接| Copy["快捷指令写入剪贴板"]
```

快捷指令发送至内网 HTTPS API，读取 `data[0].url` 后写入剪贴板。P1 提供 PWA，方便将 Web 页面添加到主屏幕。

### n8n 工作流

| HTTP Request 节点配置 | 值 |
| --- | --- |
| Method | `POST` |
| URL | PicGo-Web 的内网 HTTPS 地址加 `/api/upload`。使用宿主机转发的测试地址示例为 `http://host.docker.internal:18100/api/upload`。 |
| Authentication | Header Auth，凭证保存在 n8n Credentials |
| Header Name | `Authorization` |
| Header Value | `Bearer <API Token>` |
| Body Content Type | `Form-Data` |
| Parameter Type | `n8n Binary File` |
| Name | `files` |
| Input Data Field Name | `data`，按上游节点的实际二进制字段调整 |

可复用同一接口上传自动生成的图片、截图和报表配图。

## 11. 安全、备份与恢复

| 项目 | 设计 |
| --- | --- |
| 网络边界 | 仅向可信内网或 VPN 提供服务。远程使用通过 Tailscale 或其他 VPN 接入。HTTPS 保护会话、Token 和配置提交。 |
| Web 会话 | 单管理员账号，登录限速。生产 Cookie 使用 `HttpOnly`、`Secure`、`SameSite`。会话鉴权的写操作校验来源并实施 CSRF 防护。 |
| API Token | 使用随机生成的独立凭证，保存在客户端的凭证管理位置，支持轮换。 |
| COS 凭证 | 使用独立 CAM 子用户，授权限定至目标 Bucket、路径和所需操作。按图片访问需求明确配置 COS 或 CDN 的读取策略。 |
| 图床配置 | API 只返回脱敏状态。空白密钥输入表示保留原值。限制 `.env`、Core 配置和备份的访问权限。 |
| 文件校验 | 校验实际文件签名、大小和数量，仅接收允许的图片类型。后端使用 UUID 生成临时文件名和默认对象名，原文件名仅用于显示。 |
| 资源控制 | 上传按流写入临时区，限制队列长度和临时空间。限制图片像素数，处理结束或失败时清理文件。 |
| 插件与日志 | 默认禁止任意远程安装。日志记录结果、错误码和请求 ID，脱敏 Token、Cookie、密钥、签名 URL 等字段。 |

备份 SQLite 的一致性快照、PicGo 配置和恢复所需的应用密钥。SQLite 运行在 WAL 模式时，通过 SQLite Backup API 获取在线快照。也可在干净停机并确认 WAL 已合并后进行离线备份。备份应放在独立位置，并以加密或等效访问控制保护。恢复后核对登录、图床配置、历史记录和一条测试上传。COS 中的图片需要独立的对象备份或版本控制策略。[SQLite Online Backup API](https://sqlite.org/backup.html)

停机操作和本地恢复演练见[备份与恢复](../deployment/backup-restore.md)。

## 12. 资源预估

| 指标 | 初始估算 |
| --- | --- |
| 空闲内存 | 60–150 MB |
| 常规上传内存 | 100–300 MB |
| 容器内存上限 | 512 MB |
| 容器 CPU 上限 | 1 核 |

以上为原方案的工程估算。用 Beszel 检查常规上传、多批次排队和大图处理时的 CPU、内存和临时空间，再调整限制。

## 13. 开发路线图

三阶段目标沿用原方案，交付项根据原有 P0、P1、P2 功能和镜像发布计划整理。

| 阶段 | 交付项 | 验收标准 |
| --- | --- | --- |
| Phase 1 · MVP | 单容器部署、管理员登录与 Token、COS 配置和测试、单张及批量上传、链接生成、历史搜索、HTTP API 和基础监控。 | 浏览器与 API 都能上传，批量结果可逐文件核对，COS 上传走 HTTPS 且图片链接可访问，重建容器后配置和历史仍可用。 |
| Phase 2 · 使用体验完善 | 命名规则、图片压缩和 WebP 转换、分页标签与删除、多图床、PWA。按客户端需求验证 PicGo 兼容接口。 | 通过大图、队列、手机入口及选定客户端的验证，确认删除语义和图床切换行为。 |
| Phase 3 · 开源与生态扩展 | 受信任插件管理、COS 既有图片同步、上传与存储流量统计。使用 GitHub Actions 构建并发布 ARM64、AMD64 GHCR 镜像，接入 DIUN。 | 两种架构均可启动和上传，发布文档覆盖部署、升级、备份与恢复。 |

实际交付进度和验证结果见[实施计划与进度](../development/implementation-plan.md)。目标环境的网络可达性、COS 上传和备份恢复按验收清单核验。
