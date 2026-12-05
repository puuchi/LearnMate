# 免费部署（Cloudflare Pages + Supabase Free）

0 元方案：静态前端发布到 Cloudflare Pages 免费计划，数据与权限放在一个 Supabase Free 项目。不新增独立后端、不启用付费资源。

## 1. Supabase 线上项目

1. 新建 Supabase 项目（Free），记下项目引用与 `Project URL`、`anon public` key。**不要**把 `service_role` 或 secret key 交给前端。
2. 在受信任终端用项目引用关联并推送迁移：

```powershell
$env:SUPABASE_ACCESS_TOKEN = '<个人访问令牌>'
$env:SUPABASE_PROJECT_REF = '<项目引用>'
npx.cmd supabase link --project-ref $env:SUPABASE_PROJECT_REF
npx.cmd supabase db push --linked
```

3. 在 Supabase 控制台 Authentication 中启用 **Allow anonymous sign-ins**，并关闭邮箱注册/邮箱登录入口：本项目不需要注册、邮箱或密码，浏览器只取得技术匿名会话。
4. 初始化正式空间，得到两位使用者共用的私密链接：

```powershell
$env:SUPABASE_URL = 'https://<项目引用>.supabase.co'
$env:SUPABASE_SERVICE_ROLE_KEY = '<service_role / secret key，仅本机终端>'
$env:FRONTEND_URL = 'https://<pages 域名>'
npm.cmd run setup:space -- --json
Remove-Item Env:SUPABASE_SERVICE_ROLE_KEY
```

链接形如 `https://<pages 域名>/#space=<随机密钥>`，数据库只存它的 SHA-256。**链接本身就是访问凭据**：只私下交给两位使用者，不进仓库、不进聊天记录、不写进构建变量。密钥泄漏时用 `SPACE_ID=<空间 ID> npm.cmd run setup:space -- --rotate` 轮换，旧会话立即失效。

## 2. Cloudflare Pages 项目

1. 创建 Pages 项目（免费计划），项目名默认 `duo-study`，可用 `CLOUDFLARE_PAGES_PROJECT` 覆盖。
2. 构建设置（在 Cloudflare 侧构建时）：构建命令 `npm ci && npm run build`，输出目录 `dist`，Node 22 或更高。
3. 环境变量只放公开值：`VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY`。自定义域名和平台子域名都使用 Free 计划。

`public/_headers` 会随构建进入 `dist/_headers`，Cloudflare Pages 据此发送：

- `Referrer-Policy: no-referrer`：私密链接片段的来源地址不外泄。
- CSP 只允许同源脚本/样式，连接只允许本项目和 `*.supabase.co`（含 WebSocket）。
- 禁止被嵌入、禁止对象嵌入、无地理位置/麦克风/摄像头权限。

`index.html` 同时写入 `<meta name="referrer" content="no-referrer">`，非 Pages 托管也能保持同样的来源策略。

## 3. 从本机发布

```powershell
$env:CLOUDFLARE_API_TOKEN = '<Pages 编辑权限的 API 令牌>'
$env:CLOUDFLARE_ACCOUNT_ID = '<账户 ID>'
$env:VITE_SUPABASE_URL = 'https://<项目引用>.supabase.co'
$env:VITE_SUPABASE_ANON_KEY = '<anon public key>'
npm.cmd run deploy:pages
Remove-Item Env:CLOUDFLARE_API_TOKEN,Env:CLOUDFLARE_ACCOUNT_ID
```

`npm.cmd run deploy:pages` 会先校验四个变量、拒绝把服务端密钥打进构建、再执行 `npm run build`，最后调用 `npx --yes wrangler@4 pages deploy dist`。缺配置时脚本以非零状态退出并列出缺少的变量，不会假装部署成功。本仓库未保存任何 Cloudflare 凭据，本轮也未执行公网部署。

## 4. 发布前检查

1. 线上迁移已推送，匿名登录已启用、邮箱入口已关闭。
2. 用正式私密链接在两个独立浏览器上下文分别选「小玲」「小陈」，各自上传一题、标记学过、答一题，确认另一角色待做数不变。
3. 粘贴一段语雀内容导入一次，再粘一次确认走复用、不新增题目。
4. 新建一条两人共同日程，另一角色改期后刷新可见。
5. 用双方真实手机和常用网络各打开一次私密链接，收藏链接；确认手机端无横向滚动、按钮可单手点击。
6. `npx.cmd supabase projects list` 与 Cloudflare 用量页确认仍在免费额度内。

## 5. 免费额度与运维边界

- Supabase Free：项目长时间无请求会暂停，恢复后重新打开私密链接即可；数据库容量和匿名登录次数受免费额度限制，本用途足够。
- Cloudflare Pages Free：静态请求与构建次数有免费上限，本项目只有少量页面和一次构建。
- 备份仍走 `npm.cmd run backup` / `ops/backup.md`，不依赖云厂商付费备份；未配置 `BACKUP_DIR` 时不会声称已有异地备份。