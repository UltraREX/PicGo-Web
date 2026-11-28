# PicGo-Web 备份与恢复

以下路径基于 `compose.yaml` 的默认 `./data:/data` 挂载。备份和恢复从实际部署的 Compose 工作目录执行。若部署覆盖了数据目录或图床配置路径，使用实际挂载位置。

## 备份范围

| 内容 | 备份方式 |
| --- | --- |
| `data/database/picgo-web.db` | 用 SQLite Backup API 生成一致性快照，包含管理员密码哈希、会话、上传历史和默认链接格式。 |
| `data/picgo/config.json` | 与数据库快照同一轮复制。该文件含 COS 凭证，需要放入加密备份，限制读取权限。尚未设置图床时，记录这次备份没有图床配置。 |
| `.env` 中的 `PICGO_API_TOKEN`、`SESSION_SECRET` | 保存在独立加密的密码管理器或秘密存储中，与数据库快照分开保护。另记部署入口 `APP_ORIGIN`、端口绑定和所用代码版本或镜像标识。 |
| 腾讯云 COS 图片对象 | 使用独立的对象备份或版本控制策略。恢复本地历史后，图片链接仍取决于相应 COS 对象和访问域名。 |

## 停机备份

1. 暂停 n8n 等自动化调用，停掉 PicGo-Web，确认其他进程也已关闭数据库。停机期间生成 SQLite 快照并复制图床配置，避免两份文件取到不同时间的应用状态。
2. 在独立的加密位置新建备份目录。下面用 `sqlite3` 的 `.backup` 生成独立数据库文件，并用 `PRAGMA quick_check` 验证。将路径替换成已挂载的加密卷位置。

   ```sh
   (
     set -eu
     umask 077
     picgo_database="$PWD/data/database/picgo-web.db"
     test -f "$picgo_database"
     picgo_backup_volume=/Volumes/EncryptedBackups
     test -d "$picgo_backup_volume"
     picgo_backup_dir="$picgo_backup_volume/picgo-web/$(date '+%Y%m%d-%H%M%S')"
     mkdir -p "$(dirname "$picgo_backup_dir")"
     mkdir "$picgo_backup_dir"
     docker compose stop picgo-web
     if [ -f data/picgo/config.json ]; then
       cp data/picgo/config.json "$picgo_backup_dir/config.json"
       chmod 600 "$picgo_backup_dir/config.json"
     fi
     cd "$picgo_backup_dir"
     sqlite3 "$picgo_database" '.backup picgo-web.db'
     chmod 600 picgo-web.db
     test "$(sqlite3 picgo-web.db 'PRAGMA quick_check;')" = ok
   )
   ```

3. 把备份时间和对应的密钥版本记录在受控位置。确认快照检查通过后执行 `docker compose up -d picgo-web`，再恢复自动化调用。

SQLite 使用 WAL 模式。运行中最近的事务可能仍在 `picgo-web.db-wal`，直接复制主数据库文件会丢失这些事务。数据库本身可通过 SQLite Backup API 在线快照，图床 JSON 仍需和该快照协调时间。若要停机后直接复制主文件，先确认连接已关闭且 WAL 已成功合并。必要时对已停机的数据库执行 `PRAGMA wal_checkpoint(TRUNCATE);` 并确认返回 `0|0|0`。保留原始数据库目录直到备份通过检查。 [SQLite Backup API](https://sqlite.org/backup.html) · [WAL 说明](https://sqlite.org/wal.html) · [Checkpoint 结果](https://sqlite.org/pragma.html#pragma_wal_checkpoint)

## 停机恢复

1. 暂停自动化调用并执行 `docker compose stop picgo-web`。保留当前 `data/` 和现用密钥作为回退点。把当前 `data/` 移到受保护的独立目录，使用空的 `data/` 恢复，避免旧的 WAL 或共享内存文件和快照混用。
2. 对备份的 `picgo-web.db` 执行 `PRAGMA quick_check;`，确认结果为 `ok`。将其还原到 `data/database/picgo-web.db`。如果快照包含 `config.json`，将它还原到 `data/picgo/config.json`。保留凭证文件的私有权限，并确认容器的非 root 用户能访问图床配置、写入数据库及其所在目录。
3. 从独立的秘密存储恢复 `.env` 所需的值，并将文件权限设为 `600`。要继续接受现有自动化 Token，恢复同一 `PICGO_API_TOKEN`。要保留尚未过期的原会话，恢复同一 `SESSION_SECRET` 并使用对应的 HTTPS 入口。管理员账号随 SQLite 恢复，使用原密码登录。
4. 执行 `docker compose config --quiet` 和 `docker compose up -d picgo-web`。完成下列验收后恢复自动化调用。若需回退，先停服务，再切回保留的完整数据目录及与其对应的密钥。

## 恢复后验收

- 从实际 HTTPS 入口访问 `/healthz` 并登录管理员账号。
- 打开图床配置，核对 Bucket、地域、路径和凭证状态，再运行连接测试。
- 在相册搜索备份前的已知图片，核对日期、链接和预览。查看系统设置中的默认复制格式。
- 通过网页或自动化上传一张小图，打开返回的 HTTPS 图片地址，并确认新记录出现在相册。按部署清单记录真实 COS 与监控结果。 [部署与验收清单](checklist.md)

本地可用 Node.js 22.16 或更新的 22.x 版本运行恢复演练。脚本通过临时数据库、测试凭证和替身适配器验证 WAL 快照、恢复后登录、历史和设置，以及再次上传。

```sh
pnpm build
pnpm check:recovery
```
