# 本地空间与角色

## 当前模型

没有注册、邮箱或密码。每台设备打开同一条私密链接，选择空间中的成员即可；人数和姓名不是业务限制，默认「小玲」「小陈」只是初始化示例。浏览器自动取得 Supabase 匿名会话，只用来执行空间权限。私密密钥在 URL fragment，数据库只存 SHA-256。

- 私密链接是访问凭据：只在维护者本机保存并私下交给空间使用者，**不进仓库、不进构建变量、不写进文档**。
- 以下 ID 是原本机空间的历史定位记录，本轮隔离验收没有修改/升级它，不代表新测试空间的 ID。
- 本地 `duo-study` Supabase 的空间 ID：`00000000-0000-4000-8000-000000000001`。
- 角色：小玲 `09065f92-526b-4aaa-b254-a67c8208ed2c`，小陈 `e1b571d6-ecd5-4cb0-9719-9bcbaeb64721`。
- 前端开发地址 `http://127.0.0.1:5173`；链接形如 `http://127.0.0.1:5173/#space=<密钥>`。

## 初始化或轮换

先启动本地 Supabase 并应用迁移，再从 `npx.cmd supabase status` 取得维护用 key。管理员操作只在本地受信任终端执行。

```powershell
$s = (npx.cmd supabase status -o json 2>$null | ConvertFrom-Json)
$env:SUPABASE_URL = $s.API_URL
$env:SUPABASE_SERVICE_ROLE_KEY = $s.SERVICE_ROLE_KEY
$env:FRONTEND_URL = 'http://127.0.0.1:5173'
npm.cmd run setup:space -- --json
Remove-Item Env:SUPABASE_SERVICE_ROLE_KEY
```

- 脚本默认选择尚未设置密钥的迁移空间；已有多个时用 `SPACE_ID` 指定。
- 新空间可用 `SPACE_MEMBERS_JSON` 指定姓名数组，例如 `["甲","乙","丙"]`；已有空间新增成员由维护端 `admin_add_member` 执行，客户端无管理员权限。
- `--json` 输出 `{id,url,members}`，便于保存到本地密码管理器。脚本不会输出管理员 key。
- 轮换：`$env:SPACE_ID='<空间 ID>'; npm.cmd run setup:space -- --rotate`，旧会话立即失效，业务数据保留。
- 远程初始化必须显式追加 `--allow-remote`，并确认目标项目与空间 ID。本轮未执行任何远程初始化。

## 连接前端

开发服务器用进程环境变量取公开配置，不写入 `.env.local`：

```powershell
$env:VITE_SUPABASE_URL = $s.API_URL
$env:VITE_SUPABASE_ANON_KEY = $s.ANON_KEY
npm.cmd run dev
```

不要在前端使用 `service_role` 或 secret key。无配置时页面只提示设置方法，不会模拟登录或保存。

## 自动化验收

```powershell
npm.cmd run test:local        # 真实匿名会话 + Data API：授权、上传归属、独立进度、再练/撤销、导入幂等、共同日程、跨空间隔离
$env:E2E_BACKEND_URL = $s.API_URL
$env:SUPABASE_ANON_KEY = $s.ANON_KEY
$env:SUPABASE_SERVICE_ROLE_KEY = $s.SERVICE_ROLE_KEY
npm.cmd run test:e2e          # 两个独立浏览器上下文 + 桌面/手机视口
```

两类测试都会新建**自己的**随机空间，结束时只删除该空间、本次题目/日程和本次匿名会话；不会动主空间，也拒绝非本地地址。管理员 key 只存在于 Node 进程。

## 手工验收（两台设备）

1. 用两台设备（或两个独立浏览器配置）打开同一条私密链接，分别选小玲、小陈。
2. 各自在题库新增一道有答案的题并「标记今天学了」，确认默认题单只含自己上传的题。
3. 小玲点「从小陈的题里选」，选中小陈的题答「未掌握」：上传人仍显示小陈，小玲出现次日复习；小陈的待做数与到期日不变。
4. 小玲把某题「稍后再练」，确认当天仍在待做、排期没变；再答一次后标记消失；点「撤销上次评价」恢复。
5. 粘贴一段语雀内容导入一次，再粘一次同名内容，确认走「复用已有题」，题目数不增加。
6. 小玲新建一条含两人的日程，小陈在学习日程里改期，小玲重新进入后看到新时间。
7. 在同一设备切换角色，确认题单和待做数换成另一个角色自己的数据。

## 已知边界

- 持有链接的人可以操作两个角色；不辨认实际持机人。
- 匿名会话只用于空间授权，备份不恢复这些会话；恢复后重新打开原私密链接即可。
- 本地 `supabase stop` 只停本项目；不要用影响其他项目的 Docker 全局清理命令。