# 每日加密备份与恢复

0 元方案：用**已经有的电脑**每天导出一次加密备份；脚本只用 Node 内置模块 + 本机 `pg_dump`/`psql`（或 Docker 里的 `postgres:17-alpine` 当客户端），不新增依赖、不引入付费服务。

## 备份内容

笔记主动发送的连接、来源和冲突记录随业务表备份。答案图片按正文引用收集进同一个加密包；有图片时须配置 `BACKUP_STORAGE_URL` 和 `BACKUP_STORAGE_SERVICE_KEY`，缺少配置或图片读取失败会让本次备份失败。恢复后的图片目录与回传方法见[笔记发送说明](../docs/note-sending.md#备份恢复)。

| 内容 | 说明 |
| --- | --- |
| 业务表数据 | 以 `scripts/lib/backup.mjs` 的 `BUSINESS_TABLES` 为权威，当前 11 表，包含正式学习、试答状态、标签及关系、单成员时间记录（`BACKUP_TABLES` 可显式覆盖） |
| identity 序列 | 每张表的 `*_seq` 当前值，随 `pg_dump --data-only` 的 `setval` 一起保存，恢复后再用清单值校准 |
| 迁移全文 | `supabase/migrations/*.sql` 全部原文 + 每个文件的 SHA256 |
| 完整性清单 | 格式版本、创建时间、源库信息、每张表的行数与 SHA256、数据 SQL 的 SHA256 |
| 加密参数 | AES-256-GCM + 每包独立随机 salt(32B)/iv(12B)，密钥用 scrypt(N=32768,r=8,p=1) 从口令派生 |

**不包含**：`space_sessions`（会话→空间授权，依赖 `auth.users`）、`auth`/`storage` 等托管 schema、账号密码、service_role key。
恢复后不需要恢复匿名会话：用**原来的私密链接**在浏览器重新进入空间即可重新授权（数据库只存链接的 hash，hash 随业务表一起恢复）。

导出是**一次 `pg_dump`**（`--data-only`，pg_dump 内部一个可重复读事务），所以各表来自同一快照。

## 加密包格式（`.duobk`）

```
[0..9)   magic "DUOBACKUP"
[9]      formatVersion = 1
[10..42) salt 32 字节（每包随机）
[42..54) iv   12 字节（每包随机）
[54..-16) AES-256-GCM 密文 = gzip(JSON 清单 + 数据 SQL + 迁移全文)
[-16..)  GCM tag（头部作为 AAD，一起被认证）
```

GCM 认证失败时无法区分"口令错"和"包被改过"，脚本统一报 `BAD_PASSWORD_OR_TAMPERED`。解密成功后再逐项核对清单里的 SHA256，任何一处不符都拒绝恢复。
因此**只恢复本工具产出的、存放在可信位置的包**：能通过认证就说明包没被改过，正常包不需要人工再确认，设置好环境变量即可（无交互 opt-in）。

## 备份

```powershell
$env:BACKUP_DATABASE_URL = 'postgres://postgres:<密码>@db.<项目>.supabase.co:5432/postgres'
$env:BACKUP_DIR          = 'E:\DuoStudyBackups'     # 独立磁盘/免费私有空间挂载点，由你配置
$env:BACKUP_PASSWORD     = '<备份口令，建议 16 位以上随机串>'
$env:BACKUP_SOURCE_LABEL = '家里台式机'
node scripts/backup.mjs
```

环境变量：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `BACKUP_DATABASE_URL` | 二选一 | `postgres://user:pass@host:port/db`；口令也可只放 `PGPASSWORD` |
| `PG_CONTAINER` | 二选一 | 受信任的**本地**容器名，用 `docker exec` 导出（走容器本地认证，不推荐给云端） |
| `BACKUP_DIR` | 是 | 加密包目录；脚本会创建但不会替你找地方，异地副本要自己同步 |
| `BACKUP_PASSWORD` | 是 | 备份口令，≥8 位（建议 16 位以上随机）；丢失则备份不可恢复 |
| `BACKUP_KEEP` | 否 | 保留份数，默认 7（1–90） |
| `BACKUP_TABLES` | 否 | 覆盖业务表清单（逗号分隔） |
| `BACKUP_DOCKER_IMAGE` | 否 | 没有本机 `pg_dump` 时的客户端镜像，默认 `postgres:17-alpine` |
| `BACKUP_MIGRATIONS_DIR` | 否 | 覆盖迁移目录 |
| `PG_DATABASE` / `PG_USER` / `PGPASSWORD` / `PGSSLMODE` | 否 | `PG_CONTAINER` 模式下的库/账号；口令只通过环境变量 |

- **口令不进日志、不进命令行参数**：数据库口令一律走 `PGPASSWORD`/URL 内的口令→进程环境，备份口令只走环境变量；脚本输出只报路径、大小、SHA256、行数。
- 本地库用 Docker 客户端时 `localhost` 自动换成 `host.docker.internal`（并加 `--add-host=host.docker.internal:host-gateway`）。
- 先写 `.<包名>.tmp`，**读回解密并校验通过后原子 rename** 成正式文件名；任何一步失败都不动已有的成功副本。
- `duo-study-backup-index.json` 记录每个成功包（大小/SHA256/行数/迁移名），`duo-study-backup-last-success.txt` 单独记录**最近一次成功时间**——恢复点就取决于这一行。
- 只对**本脚本自己命名且登记为成功**的最近 7 个 `.duobk` 做保留清理；目录里的其他文件（手工包、说明、同步工具文件）一律不动。
- `node scripts/backup.mjs --dry-run` 只检查配置，不连接数据库。

## 恢复（只允许隔离空库）

恢复写操作只允许落在**隔离的本地演练库/容器**，默认拒绝任何主库：

- `RESTORE_CONTAINER` 必须匹配 `duo-restore-check-*`；
- `RESTORE_DATABASE_URL` 主机必须是 `localhost/127.0.0.1/::1/host.docker.internal`，库名必须匹配 `duo-restore-check-*`；
- `supabase_db_*`、`duo-study`、`postgres`、`template*` 一律拒绝；
- 目标业务表必须**全空**：非空直接报 `TARGET_NOT_EMPTY`，一个字节都不写。迁移已应用但业务表全空的目标可以直接灌数据（跳过迁移）；全新的空 schema 会先应用包内迁移。

完整 Supabase 项目做目标时 `auth` schema 已初始化，直接可用；本地演练容器请先跑 `tests/database/bootstrap.sql` 提供 roles/`auth` 最小 fixture（只用于测试）。

```powershell
$env:BACKUP_PASSWORD = '...'
# 只校验包，不连数据库
node scripts/restore.mjs --verify-only --file E:\DuoStudyBackups\duo-study-backup-20261204T033000Z.duobk

# 恢复演练
$env:RESTORE_CONTAINER = 'duo-restore-check-20261204'
node scripts/restore.mjs --file E:\DuoStudyBackups\duo-study-backup-20261204T033000Z.duobk
```

执行顺序：解密 → 核对全部 SHA256 → 目标安全检查（空库/半迁移/陌生表）→ 应用包内迁移（仅全新空库）→ 一个事务灌数据 → 序列校准 → 恢复后行数与备份清单逐表核对（不一致直接判失败）。

演练后按内容自查清单：

1. 空间 hash 未变（原私密链接仍能进入；新设备同样用原链接授权）；
2. 所有成员 ID、昵称、颜色都在（`member IDs` 必须保留，否则历史记录会失去归属）；
3. 题库正文/来源/上传关系与标签关系；
4. 每人成员独立正式进度、试答历史/状态及当天再问标记；
5. 单成员时间记录的归属、完整/进行中起止及历史拆分关联；
6. `import_batches` 幂等回执（重试旧请求仍返回原结果）；
7. `space_sessions` 为空（会话不恢复，属于预期）。

恢复演练脚本（真容器、真 `pg_dump`、真恢复）：

```powershell
node scripts/test-backup.mjs     # 26 项内容核对；结束后只删除自己创建的两个容器
```

## Windows 每日计划任务

1. **由操作者显式运行安装脚本**（不会自动注册；脚本内含 `-DryRun` 预览）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Install-BackupTask.ps1 `
  -BackupDir 'E:\DuoStudyBackups' -TimeOfDay '03:30' -DryRun     # 先看它要做什么
powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Install-BackupTask.ps1 `
  -BackupDir 'E:\DuoStudyBackups' -TimeOfDay '03:30'
```

2. 安装脚本会：交互式读取数据库 URL 和备份口令（SecureString）→ 用**当前用户 DPAPI** 写 `%LOCALAPPDATA%\DuoStudy\backup-credential.xml` → 注册 `DuoStudy-DailyBackup` 任务（每天固定时间、`StartWhenAvailable` 错过补跑、`MultipleInstances IgnoreNew` 禁止并发、限定当前用户、普通权限）。
3. **密钥不进命令行、不进仓库**：任务动作里只有 `Run-BackupTask.ps1` 和凭据文件路径；`Run-BackupTask.ps1` 把 DPAPI 凭据解密到进程环境变量后调用 `scripts/backup.mjs`，`finally` 里立即清除。
4. 日志在 `%LOCALAPPDATA%\DuoStudy\logs\backup-*.log`，只含路径/行数/SHA256，不含口令。
5. 任务只在当前用户登录时运行（DPAPI 需要用户配置）；关机/休眠错过的日子会在下次登录后补跑一次——补跑的是**当时**的库，不是错过的历史时间点。

暂停或删除任务：

```powershell
Disable-ScheduledTask -TaskName 'DuoStudy-DailyBackup'   # 暂停
Enable-ScheduledTask  -TaskName 'DuoStudy-DailyBackup'   # 继续
Unregister-ScheduledTask -TaskName 'DuoStudy-DailyBackup' -Confirm   # 删除
Get-ScheduledTaskInfo -TaskName 'DuoStudy-DailyBackup'   # 上次/下次运行与结果
```

## 现实边界（不要当成异地备份）

- 脚本只把包写到 `BACKUP_DIR`。**是否真的在另一台设备/免费私有空间，取决于你把它指向哪里并自己同步**；本文档不声称已经异地。
- 只保留最近 7 个成功包：连续 7 天没成功备份，恢复点就会变旧；看 `duo-study-backup-last-success.txt` 判断。
- 备份口令遗失 = 备份不可恢复（没有后门）。口令泄露 = 拿到包的人可以解密，所以要更换口令并做一份新备份、删除旧包。
- Free 项目可能因低活跃暂停：恢复顺序是先在控制台恢复项目/数据库，再按上面的步骤在隔离库演练，最后用原私密链接重新进入；如果链接 hash 也丢了，才会用到"维护端轮换访问"（新私密链接）。
- 迁移以包内文本为准：恢复时先应用整包迁移再灌数据；`supabase/migrations` 之后若有新迁移，旧包恢复出来的是当时的结构，随后用新迁移升级即可。
