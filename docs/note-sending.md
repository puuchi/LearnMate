# 笔记主动发送

本轮交付源码、可构建的 Obsidian 插件和 Chrome/Edge 扩展，以及来源更新、连接管理、冲突处理和私有图片入口。没有定时扫描或保存即自动上传。

## 使用

先在左上角选择成员，再进入题库的「连接笔记与待处理」选择软件、生成一次显示的连接配置，归属自动使用当前成员。已连接和待处理只展示当前成员的记录。插件凭据绑定创建时的空间和成员，不使用空间入口密钥，也不能直接读取题库或写评价。连接可解除。

- Obsidian：当前笔记点击侧栏发送；文件和文件夹的右键菜单支持批量选择。默认只接受 `40_Interviews` 及子目录。插件自动维护 `learnmate_id`，提取一级标题与「面试参考答案」完整章节，不包含回答骨架、个人回答或复习记录。末尾 `<font>` 包裹的四位日期标记会去除。
- 语雀：当前题标题旁发送此题；文档顶部发送本篇或勾选几题。只接受正常阅读页，编辑后需先完成语雀原有的发布／更新操作。按同级题目标题划分，题内更深标题、列表和代码仍是答案。缺少稳定标题 ID、正文为空或图片无法取得时不提交残缺内容。
- 两端都不需要学习网页保持打开；只有主动点击才发送。结果未知时持久化原请求，后续先重试原请求；明确拒绝后可以修正或重新连接。

## 重复更新

`note_sources` 以空间、软件、命名空间、文档标识和题目标识唯一关联系统题目，并保存上次确认的来源正文和来源修订号。Obsidian 使用仓库标识与笔记 UUID；语雀使用知识库路径、文档路径和标题锚点。

服务端在同一事务中处理题目、来源和回执：源未变则跳过；仅源变化则更新；两边正文都变化时进入待处理。标签变化不构成正文冲突，不会被发送覆盖。更新不会重置个人复习进度。

旧来源修订号不能覆盖新修订。不同来源的同名题只产生候选，不静默合并；用户可关联并选择版本，或明确另存为不同题。部分题目发送不代表其余题目被删除。当前不会自动传播来源删除。

语雀文档路径或标题锚点被平台重建时，来源身份可能变化；系统用同名候选防止静默重复／覆盖，需用户确认。当前免费扩展不调用会员 OpenAPI，不抓取编辑器内尚未发布的草稿。网页改变 DOM 结构需要更新适配器。

## 构建和安装

```powershell
npm.cmd ci
npm.cmd run build
```

构建时同时生成：

- `public/integrations/learnmate-obsidian.zip`
- `public/integrations/learnmate-yuque.zip`
- `public/integrations/install.html`

Vite 开发服务器与生产构建均提供上述下载地址。解压后的测试构建位于 `artifacts/connectors`。安装说明随包提供；目前采用手动安装，尚未发布到社区插件市场或浏览器商店。

## 后端升级

先用匹配已有迁移链的脚本备份已有库，再应用追加迁移：

1. `20261208000100_note_sending.sql`：连接、来源、冲突与发送 RPC。
2. `20261208000200_note_assets.sql`：私有 `note-assets` bucket 和按空间读取策略。
3. 同步发布前端和 `supabase/functions/note-assets` Edge Function。

`supabase/config.toml` 已为后续本地启动启用 Storage 和 Edge Runtime。部署函数可使用 `supabase functions deploy note-assets`，其 JWT 检查关闭是因为入口自行验证单用途连接凭据；函数使用运行环境中的 service role 访问私有 Storage，插件不持有管理员密钥。当前正在运行的既有本地／云端库不会仅因编译自动升级。

私有图片按空间和 SHA256 寻址，每张最大 8 MB，支持 PNG、JPEG、GIF、WebP。Obsidian 读取答案引用的附件；远程图片入口只接受语雀 CDN 地址，重定向同样受限。图片全部准备成功后才提交题目。网页使用当前空间授权获取临时图片地址。

## 备份恢复

新业务表已纳入既有加密备份。备份脚本会从 SQL 快照中收集所有 `learnmate-asset:` 引用，按哈希读取对应图片并放入同一个加密包。包含图片时必须配置维护端的 `BACKUP_STORAGE_URL` 和 `BACKUP_STORAGE_SERVICE_KEY`，否则备份明确失败，不能误报完整。

数据库恢复仍限定在隔离空目标。包中的图片会校验后提取到恢复报告的 `noteAssetsDir`，原有不同内容不会被覆盖。配置隔离本机 Supabase 的 `RESTORE_STORAGE_URL`、`RESTORE_STORAGE_SERVICE_KEY` 后，可用 `node scripts/restore-note-assets.mjs <noteAssetsDir>` 恢复到私有 bucket。此脚本拒绝远端目标。

## 验证

```powershell
npm.cmd run verify
npm.cmd run test:db
npm.cmd run test:contract
npm.cmd run test:upgrade
node scripts/check-note-ui.mjs
```

浏览器脚本只使用隔离 profile、模拟笔记与拦截的接口，验证连接界面、扩展真实按钮和发送协议，不向实际语雀或原学习空间写测试数据。真实 Obsidian 目录可单独只读验收提取结果。真实语雀账号完整发送还需要安装扩展及升级后端后联调，不能用模拟页面测试替代该验收。

## 本机接入记录（2026-12-08）

当前开发网页 `http://127.0.0.1:5173` 连接的本地后端为 `http://127.0.0.1:55321`（`duo-review-web`）。接入前已保存加密备份和原后端配置到被 Git 排除的 `artifacts/local-note-backup`，随后启用 Storage / Edge Runtime 并应用上述两条追加迁移。

`scripts/check-note-local.mjs` 已在这套真实本地服务中验证连接、私有图片上传和签名读取、重复发送、源答案更新、双向修改冲突、保留学习档位与解除连接。脚本只使用随机自检空间，完成后清理自建空间、题目、图片和匿名用户。常用空间的已有内容保留。Obsidian 与浏览器扩展仍需用户首次安装并粘贴连接配置；真实语雀文档的结构适配需要安装后验收。
