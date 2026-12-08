# 双人学习 / LearnMate

共享空间的学习工具。当前业务规则、接口和必要页面调用已实现多成员、正式学习/试答分离、最后有效评价排期、标签/追加导入及单成员时间记录。成员分列、悬停加号、触控与视觉布局是下一轮前端调整；Windows/Android 安装包在网页流程确认后实施。

产品依据见[当前产品规则](双人学习-首版设计与实施计划.md)，已交付接口见[接口合约](docs/core-contract.md)，实现与验收清单见[产品交付记录](docs/product-delivery.md)。不要把历史文档中的固定两人、失败优先或共同日程当作当前规则。

## 当前能力

- **私密入口**：自动匿名会话换取空间授权，不注册、不输入密码；设备记住所选成员，不识别实际持机人。成员列表可变，第三位能进入、选择、正常读写。
- **学习清单**：上传归属、学习关系分别保存。新增/导入默认让上传者当天加入，标题必填、答案选填；他人题可主动加入，编辑正文不改变关系，重复加入不重置进度。
- **试答**：未加入题可以试答，但不会建立长期进度或到期日。试答后同日加入仍是当天新待复习题，不追溯试答。
- **统一复习**：个人清单汇总全部已加入题，按标签或上传人筛选；手选、随机、再问共用题卡。当天最后一次有效正式评价从当天起点重算，撤销恢复剩余最后结果。再问当日有效，不混入普通随机候选。
- **笔记导入**：HTML/Markdown/纯文本，连续追加保留前一次人工修改和条目 ID；去双链标记但保留文字，代码示例不清理。含糊片段需手工确认题名。标签提取、建议和删改，批次与版本防重复/覆盖；有可选样例入口，不依赖收费 AI。
- **时间记录**：默认全体周视图，单成员归属、标题和结束可空。拖选完整范围直接保存，点刻度开始/结束同一条记录，刷新可继续结束；可代记、改起止、拖动/拉伸、删除并显示实际时长。每成员最多一条进行中由服务端唯一约束/事务保证。
- **可靠写入**：空间隔离、服务端上海日期、版本、事务和幂等回执；结果未知保留冻结请求，确认后才换题。没有模拟保存、离线写入或自动后台补传。

## 本地运行

笔记主动发送已新增 Obsidian 插件和语雀浏览器扩展的实现，安装包随 `npm run build` 生成。来源追踪、重复更新、版本冲突与私有附件的使用及升级步骤见[笔记发送说明](docs/note-sending.md)。正在运行的既有库需先备份并应用新增迁移、部署附件函数后接入。

开发要求 Node.js 22.12+、npm、Docker Desktop（Linux 容器）。最终用户使用安装包时不需这些工具，当前尚未打包。

```powershell
npm.cmd ci
npx.cmd supabase start
npx.cmd supabase db push --local --yes
# 设置 SUPABASE_URL 和维护环境 SUPABASE_SERVICE_ROLE_KEY 后初始化空间
npm.cmd run setup:space -- --json
# 使用公开值设置 VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY 后启动前端
npm.cmd run dev
```

`setup:space` 输出私密链接，形如 `http://127.0.0.1:5173/#space=…`。它就是访问凭据，只私下保存，不提交、不放进前端构建。`SPACE_MEMBERS_JSON` 可提供姓名数组，例如 `["甲","乙","丙"]`；已有空间添加成员由维护端 `admin_add_member` 执行。修改成员列表后重新打开/刷新入口取得新上下文。

前端仅使用公开 URL/key，**不能使用 service_role/secret key**；没有配置时只提示设置方法。本地默认开启匿名认证、关闭邮箱入口。运行中的既有库升级前先备份，不能对已有数据执行测试用的 db reset。

## 检查

```powershell
npm.cmd run verify       # AST 边界门禁 + 单测 + TypeScript/生产构建，无需 Docker
npm.cmd run test:db      # 临时 PostgreSQL：权限、学习/试答、排期撤销、标签、时间、真实并发
npm.cmd run test:contract # 临时 PostgreSQL：全部 14 个客户端 RPC 参数/返回契约
npm.cmd run test:upgrade # 五迁移旧版本有数据升级 + 全字段核对 + 全部业务表备份恢复
npm.cmd run test:backup  # 真实加密导出与隔离恢复演练
npm.cmd run test:e2e     # 无后端变量时为未配置冒烟；配置后执行三成员真实产品流程
```

本地真实接口及浏览器验收（只连接本地，创建自己的临时空间并清理明确登记的匿名用户）：

```powershell
$s = (npx.cmd supabase status -o json 2>$null | ConvertFrom-Json)
$env:SUPABASE_URL = $s.API_URL
$env:E2E_BACKEND_URL = $s.API_URL
$env:SUPABASE_ANON_KEY = $s.ANON_KEY
$env:SUPABASE_SERVICE_ROLE_KEY = $s.SERVICE_ROLE_KEY
npm.cmd run test:local
npm.cmd run test:e2e
```

Windows 浏览器测试使用已安装 Microsoft Edge，其他平台先 `npx playwright install chromium`。CI 分构建/单测、数据库/升级恢复、浏览器冒烟；本轮三成员真实浏览器流程另在专用本地 Supabase 验证，不触碰原空间。实测结果见[验证记录](docs/verification.md)。

## 目录与权威来源

- `src/App.vue`：空间授权、匿名会话、本设备成员恢复。
- `src/Workspace.vue`：导航、合成锁、模块变化通知；题库和日历按需加载。
- `src/features/review/`：正式/试答题单、队列、题卡、再问和撤销。
- `src/features/questions/`：题库与标签、笔记解析、独立导入草稿及样例校验。
- `src/features/calendar/`：单成员时间记录的窗口、刻度调用、表单与拖动恢复。
- `src/lib/`：唯一 SDK 入口、可执行 RPC schema/派生类型、写入生命周期、安全 Markdown。
- `supabase/migrations/`：追加式结构、空间 RLS、服务端规则与事务。旧迁移保留保证初始化和恢复链。
- `tests/database/current/`：现行 SQL 与并发场景；`tests/database/bootstrap.sql` 仅隔离测试用 Auth fixture。
- `scripts/`、`ops/`：初始化、部署、加密备份恢复及验收。备份表清单以 `scripts/lib/backup.mjs` 的 `BUSINESS_TABLES` 为准。

题目保存与笔记发送会按规则自动分配知识点标签，保留人工增删；词表与行为说明见[自动标签](docs/auto-tags.md)。

[架构治理记录](docs/architecture-governance.md)包含依赖、状态所有权、决策与批次记录。`npm.cmd run check:architecture -- --json` 输出实际依赖图。

## 升级、部署与备份

已有空间升级须先用匹配旧版本迁移链的工具备份，再同步发布新客户端和追加迁移。旧共同记录会保留全部历史信息并拆成单成员记录，旧题目/评价/正式进度/回执不重算；历史仅入库题不会擅自标为已学。旧 `p_participants` 时间写接口退役，新客户端使用 `p_member`，不支持新旧客户端长期混写。

部署仍可选 Cloudflare Pages + Supabase 免费档，见[部署说明](ops/deploy.md)；是否实际免费、可达与暂停恢复需实测。加密备份和隔离恢复见[备份说明](ops/backup.md)。未配置凭据、异地目录与长期密码时，不宣称已上线或已启用每日异地备份。
