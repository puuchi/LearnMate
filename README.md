# 双人学习

多人学习空间，目前实现供两个角色使用。[产品规则与实施计划](双人学习-首版设计与实施计划.md)记录目标行为和待定问题；现有技术实现见[项目架构](双人学习-项目架构.md)与[接口合约](docs/core-contract.md)。下列功能描述当前版本。

## 当前功能

- **打开即用**：两人共用一条私密链接，首页直接选「小玲」或「小陈」。不注册、不输密码、没有退出登录；每台设备各自记住本机角色，换人不影响另一台设备正在答的题。
- **上传归属**：新增或粘贴导入时显示当前上传角色；同一道题可被两人分别上传复用，不复制正文、不静默覆盖答案。
- **统一题单**：默认自己上传来源的已学到期/逾期题；可切到搭档来源手选或勾选多道随机抽题，答题角色不变。仅入库未学题不计入今日待做。
- **同一题卡**：看答案后选「掌握 / 未掌握」，结果只记当前答题角色；「稍后再练」当天有效、不改排期；可撤销当天最近一次评价。
- **语雀导入**：粘贴 HTML 或纯文本，预览可改字段、合并、拆分；同名题明确选择复用/更新/异题；固定批次重试不会重复造题。
- **学习日程**：FullCalendar 免费版日/周/月视图，上海时区；可按角色筛选，表单、拖动、拉伸都走版本检查，共同安排两人均可改期。
- **服务端权威**：权限、资格、上海日期、排期、幂等和事务都在 PostgreSQL 函数内；前端只负责显示和本轮抽题顺序。没有模拟数据、模拟保存或离线写入。

## 运行

要求：Node.js 22.12+、npm、Docker Desktop（本地 Supabase 与数据库测试需要，Linux 容器）。Windows PowerShell 用 `npm.cmd` / `npx.cmd`。

```powershell
npm.cmd ci
npx.cmd supabase start          # 首次会下载镜像，可能需要几分钟
npx.cmd supabase db push --local --yes
npm.cmd run setup:space -- --json
npm.cmd run dev
```

`setup:space` 会在终端输出私密链接（形如 `http://127.0.0.1:5173/#space=…`），只保存到本地妥善位置，不提交、不粘进代码。链接就是访问凭据。

本地默认只启用匿名登录，邮箱登录入口关闭。前端用进程环境变量 `VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY`（`npx.cmd supabase status` 里的公开值）连接后端；不要使用 service_role 或 secret key。没有后端配置时页面只提示设置方法。

## 检查

```powershell
npm.cmd test          # 前端单元测试：队列、日期、Markdown、题卡、题库/解析、日历、备份
npm.cmd run build     # TypeScript 检查 + 生产构建（题库、日历按模块懒加载）
npm.cmd run test:db   # 临时真实 PostgreSQL：迁移、权限、角色/上传、再练/撤销、导入、日程、并发
npm.cmd run test:contract # 隔离 PostgreSQL 实际调用全部客户端 RPC，校验参数与返回 JSON
npm.cmd run verify    # AST 架构门禁 + 单测 + 类型检查和构建（不需要 Docker）
npm.cmd run test:e2e  # 未配置后端时跑无后端冒烟；配置 E2E_BACKEND_URL 后跑真实双设备流程
npm.cmd run test:local # 本地真实匿名会话 + Data API 接口验收
npm.cmd run test:backup # 加密备份/恢复单测与隔离演练
```

Windows 浏览器测试使用已安装的 Microsoft Edge；其他系统先 `npx playwright install chromium`。

真实双设备验收（需要本地 Supabase）：

```powershell
$s = (npx.cmd supabase status -o json 2>$null | ConvertFrom-Json)
$env:E2E_BACKEND_URL = $s.API_URL
$env:SUPABASE_ANON_KEY = $s.ANON_KEY
$env:SUPABASE_SERVICE_ROLE_KEY = $s.SERVICE_ROLE_KEY
$env:SUPABASE_URL = $s.API_URL
npm.cmd run test:local
npm.cmd run test:e2e
```

两类浏览器测试都只创建**自己的**临时空间并清理该空间和本次匿名会话，不触碰正式空间。维护密钥只在 Node 测试进程使用。

## 目录

- `src/App.vue`：匿名会话、私密链接授权、本机角色选择。
- `src/Workspace.vue`：导航、角色切换锁、模块间变化通知；题库与日历按需加载。
- `src/features/review/`：独立复习工作区、题单、队列、题卡、再练和撤销。
- `src/features/questions/`：题库、上传归属、笔记解析、独立导入草稿与批量确认。
- `src/features/calendar/`：日程视图与表单。
- `src/lib/`：可执行 RPC 契约、唯一 SDK 传输入口、公共写入状态、安全 Markdown。
- `supabase/migrations/`：表、空间 RLS、事务 RPC（追加迁移，旧历史保留）。
- `tests/`：单元测试、`database/current/` 数据库测试（含 `concurrency/`）、`e2e/` 浏览器验收。
- `scripts/`、`ops/`：空间初始化、免费部署、加密备份与恢复。

架构地图、状态所有权、决策记录、逐批结果及未实现产品任务见 [架构治理记录](docs/architecture-governance.md)。`npm.cmd run check:architecture -- --json` 输出当前源码依赖图；`.github/workflows/verify.yml` 为 CI 验证入口。

## 免费部署与备份

- 部署：Cloudflare Pages Free + Supabase Free，0 元，步骤见 [免费部署](ops/deploy.md)。`npm.cmd run deploy:pages` 在缺少凭据或公开配置时明确失败，不会假装上线。
- 备份：AES-256-GCM + scrypt 加密导出，保留最近 7 份，隔离空库恢复核对，见 [备份与恢复](ops/backup.md)。未配置 `BACKUP_DIR` 和长期密码前，不会声称已启用每日异地备份。

当前验证结果与外部待验收项见 [验证记录](docs/verification.md)。
