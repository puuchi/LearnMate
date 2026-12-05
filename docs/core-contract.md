# 当前接口与架构合约

本文记录已实现的接口。后续接口演进以[当前产品规则](../双人学习-首版设计与实施计划.md)为准；本文中的双角色、来源筛选和日程必填参数描述现状。

## 边界

- 单仓库、Vue 3/TS/Vite 静态前端、一个 Supabase Free 项目、Cloudflare Pages 免费域名。
- 不辨认持机人。浏览器使用 Supabase 自动匿名会话（无注册/密码界面）换取受限空间访问。私密链接片段 `#space=<高熵密钥>` 由维护端创建，数据库仅存 hash；持有链接可以操作该空间两个角色，不能访问别的空间。密钥禁止编译进前端或提交仓库。
- 角色选择保存在本设备，以空间 ID 为键；切换重新取题并清理旧队列，不同步其他设备选择。评价参数冻结于打开的卡片上下文。
- 上传关系是 role + question 多对多；进度是 role + question 唯一；浏览不创建进度，显式标记学过或实际提交首次评价才创建。
- 默认自己的来源与待复习题。可切搭档来源，挑一题或多选后随机；来源筛选不改变答题角色。仅入库未练题不计入今日待做，但可以在选题中主动练习。
- 同一题单和题卡。「稍后再练」当天有效，标记不改排期；完成后可再标记；再次评价仍从当日起点重算，失败优先且每天最多升降一档。
- 所有写入校验空间访问、角色/题目同空间、版本、服务端上海日期，请求 ID 和完整内容一致性。事务锁定角色+题目。无模拟保存。

## Types（src/lib/types.ts）

`Member { id,space_id,nickname,color }`

`Question { id,space_id,title,answer_markdown,source:string|null,version,uploaded_by:string[] }`

`TodayItem { question_id,title,answer_markdown,source,question_version,version,first_learned_on:string|null,due_date:string|null,stage,reinforcement,practice_again_on:string|null,learned,pending,can_start,completed_today,reason,uploaded_by:string[],latest_record_id:string|null }`。

`Today { business_date,role_id,source_id,items:TodayItem[],last_review:{record_id,question_id,version}|null }`。

## 公共 RPC

参数均 p_ 前缀，UUID 参数未标类型时为 uuid。返回 jsonb，日期用 ISO 字符串。

- `space_open(p_key text)`：自动取得匿名 Auth 会话后调用，授予当前会话空间访问，返回 `{id,title,members:Member[]}`。
- `space_context(p_space)`：已有授权会话恢复空间，返回同上。
- `space_today(p_space,p_role,p_source)`：按上传来源返回候选题及当前答题角色状态。未练题 version=0,pending=false,can_start=true；已学题遵循到期/今日完成/稍后再练。默认题单筛 pending/今日完成，选题器用 can_start。reason=`new|due|overdue|again|unlearned|completed`。
- `space_submit(p_space,p_role,p_question,p_rating text,p_seen_date date,p_expected_version int,p_question_version int,p_request_id)`：rating=`mastered|unmastered`，返回 `{record_id,due_date,version}`。首次答未练题允许 version=0；提交成功才创建进度。已完成后须先标记稍后再练才能再次评价。顺序重试原样返回原回执；同一请求并发时只有一个事务成功，另一个得到 `ALREADY_COMPLETED`，不会重复记账，改动内容的同请求被 `REQUEST_MISMATCH` 拒绝。
- `space_again(p_space,p_role,p_question,p_waiting boolean,p_seen_date date,p_expected_version int,p_request_id)`：当日稍后再练/取消，返回 `{version}`。标记当天有效、不改排期；标记前必须完成过一次答题，取消不要求记录仍有效。
- `space_undo(p_space,p_role,p_record_id,p_expected_version int,p_request_id)`：核对同空间同角色当天最近有效题目记录，不要求识别持机人，返回 `{due_date,version}`。不覆盖后来独立的稍后再练变更。
- `space_library(p_space,p_source default null)`：返回 Question[]。null 为整个空间题库；传角色 ID 则只取该角色上传的题。
- `space_save_question(p_space,p_uploader,p_id,p_title text,p_answer text,p_source text,p_expected_version int,p_request_id)`：返回 Question。新建/编辑并记录当前上传角色，不自动学习。版本检查、请求重试。
- `space_mark_learned(p_space,p_role,p_question_ids uuid[],p_request_id)`：显式标记该角色学过；空答案拒绝，重复不重置阶段，返回 `{count}`。
- `space_confirm_import(p_space,p_uploader,p_batch_id,p_items jsonb,p_learners uuid[])`：原子导入与首学，返回 `{count,learned_count}`。每项 `{id,title,answer_markdown,source,action:'create'|'reuse'|'update',expected_version:number|null,allow_duplicate?:boolean}`。reuse 保留已有答案；update 显式覆盖、检查预览版本；create 同名题须显式 allow_duplicate=true 才保留为异题。缺答案可入库但跳过首学。p_learners=[] 仅入库、[role.id] 本人学了、两个角色 ID 两人学了。所有项加入当前上传角色关系。固定批次 UUID、固定内容、稳定题目 UUID 重试。
- `space_schedules(p_space,p_start timestamptz,p_end timestamptz)`：按时间窗返回 Schedule[]。Schedule=`{id,title,starts_at,ends_at,participant_ids:string[],created_by,version}`。
- `space_save_schedule(p_space,p_role,p_id,p_title text,p_start timestamptz,p_end timestamptz,p_participants uuid[],p_expected_version int,p_request_id)`：返回 Schedule。个人安排仅所选参与角色可改，共同安排两角色均可改。新建参与者须含当前角色；结束晚于开始；检查版本和幂等。
- `space_delete_schedule(p_space,p_role,p_id,p_expected_version int,p_request_id)`：同权限和版本保护，返回 `{deleted:true}`。

客户端不直接写表。公共函数固定 search_path 并检查空间权限。成员表保留历史名称 members，但 user_id 改名 id，表示角色 ID，解除 Auth 用户绑定。旧 RPC 撤销客户端执行权限；旧历史不删除。

## 持久化与备份

业务表：`spaces`（空间+密钥 hash）、`members`（角色）、`question_uploads`（上传关系）、`questions`、`learning_progress`、`review_records`（保留旧列作为历史，新增 actor_session_id 仅作会话溯源，不依赖 Auth 外键）、`schedules`、`import_batches`（统一幂等回执）。

`space_sessions` 为会话→空间临时授权，依赖 auth.users；不备份旧匿名会话，恢复后通过原私密链接重新进入。业务数据不能依赖被排除的会话。备份包含业务表、迁移、格式版本、完整性校验，加密保留 7 份，不发布管理员 key。旧无上传信息的题不猜归属，在全题库中保留，显式保存/复用时补关系。

## UI 子模块

`QuestionLibrary.vue` props `{spaceId:string,role:Member,members:Member[]}`，emits `changed()`、`busy(boolean)`。

`StudyCalendar.vue` props 同上，emits `busy(boolean)`。显式「新建日程」按钮与点空白时间、点事件、拖动/拉伸共用同一表单；待确认的保存/删除结果期间拒绝替换表单。

录入/导入显示上传角色，答题卡显示答题角色。只保留功能文字。成熟库：markdown-it、Turndown+GFM，FullCalendar Standard Vue3/dayGrid/timeGrid/interaction，可使用免费的 luxon3 插件固定上海时区。不得引入收费接口、独立服务端应用或替换后端。

## 维护脚本

- `npm.cmd run setup:space`：`admin_create_space` 建空间与两角色，输出私密链接；`--rotate` 轮换密钥并撤销旧会话；默认只允许本地，远程需 `--allow-remote`。旧 `setup:members` 已停用。
- `npm.cmd run test:db` / `test:local` / `test:e2e` / `test:backup`：数据库、真实本地接口、浏览器双设备、加密备份与隔离恢复。
- `npm.cmd run backup` / `restore`：加密导出与隔离空库恢复，详见 `ops/backup.md`。
- `npm.cmd run deploy:pages`：校验 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY` 后构建并部署到 Cloudflare Pages；缺配置即非零退出。`public/_headers` 发布 `Referrer-Policy: no-referrer` 与仅允许本项目 Supabase 的 CSP。详见 `ops/deploy.md`。
