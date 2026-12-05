// 旧的双账号初始化已废弃：现在每台设备只选角色，没有注册、邮箱或密码。
console.error('旧的账号初始化已停用。当前模型是「私密空间链接 + 两个角色」，请运行 npm.cmd run setup:space（见 ops/local-accounts.md）。')
process.exitCode = 1