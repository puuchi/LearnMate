#Requires -Version 5.1
<#
.SYNOPSIS
    注册「双人学习」每日加密备份计划任务（只由操作者显式运行，不在安装/构建时自动执行）。

.DESCRIPTION
    - 交互式读取数据库连接串和备份口令（SecureString），用当前用户 DPAPI 加密保存到
      %LOCALAPPDATA%\DuoStudy\backup-credential.xml。仓库和任务命令行里都不出现密钥。
    - 任务动作只有 Run-BackupTask.ps1 和凭据文件路径；每天固定时间运行，
      StartWhenAvailable（错过补跑）、MultipleInstances IgnoreNew（禁止并发）、限定当前用户。
    - 只在当前用户登录时能运行（DPAPI 需要用户配置）。

.PARAMETER BackupDir
    加密包保存目录。应指向独立磁盘或免费私有空间的挂载点；脚本不会替你验证是否真在异地。

.PARAMETER TimeOfDay
    每天运行时间，24 小时制 HH:mm，默认 03:30。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Install-BackupTask.ps1 `
        -BackupDir 'E:\DuoStudyBackups' -TimeOfDay '03:30' -DryRun

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Install-BackupTask.ps1 `
        -BackupDir 'E:\DuoStudyBackups' -TimeOfDay '03:30'
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$BackupDir,

    [string]$TimeOfDay = '03:30',

    [string]$TaskName = 'DuoStudy-DailyBackup',

    [ValidateRange(1, 90)]
    [int]$Keep = 7,

    [string]$SourceLabel = '',

    [string]$CredentialPath = (Join-Path $env:LOCALAPPDATA 'DuoStudy\backup-credential.xml'),

    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function ConvertTo-PlainText {
    param([Parameter(Mandatory = $true)][Security.SecureString]$Secure)
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$runScript = Join-Path $PSScriptRoot 'Run-BackupTask.ps1'
if (-not (Test-Path -LiteralPath $runScript)) { throw "找不到 Run-BackupTask.ps1：$runScript" }
if (-not (Test-Path -LiteralPath (Join-Path $repoRoot 'scripts\backup.mjs'))) {
    throw "找不到 scripts\backup.mjs（仓库根：$repoRoot）"
}

if (-not ($TimeOfDay -match '^([01]\d|2[0-3]):[0-5]\d$')) {
    throw "TimeOfDay 必须是 HH:mm（24 小时制），收到：$TimeOfDay"
}

$BackupDir = [IO.Path]::GetFullPath($BackupDir)
if ($BackupDir.StartsWith([IO.Path]::GetFullPath($repoRoot), [StringComparison]::OrdinalIgnoreCase)) {
    Write-Warning "备份目录在仓库内部（$BackupDir）。仓库不是独立设备，建议改到别的磁盘/同步目录。"
}

if (-not (Test-Path -LiteralPath $BackupDir)) {
    if ($DryRun) { Write-Host "[dry-run] 将创建目录 $BackupDir" }
    else { New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null }
}

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) { throw 'PATH 里找不到 node，请先安装 Node.js（本仓库已在使用）。' }

$credentialDir = Split-Path -Parent $CredentialPath
$triggerTime = [datetime]::ParseExact($TimeOfDay, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
$actionArgs = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -CredentialPath "{1}"' -f $runScript, $CredentialPath

Write-Host ''
Write-Host '计划任务配置：'
Write-Host "  任务名    : $TaskName"
Write-Host "  运行时间  : 每天 $TimeOfDay（StartWhenAvailable：错过补跑）"
Write-Host "  并发      : IgnoreNew（上一次没结束就不启动新的）"
Write-Host "  运行身份  : $env:USERDOMAIN\$env:USERNAME（仅当前用户，普通权限）"
Write-Host "  备份目录  : $BackupDir"
Write-Host "  凭据文件  : $CredentialPath（Export-Clixml + 当前用户 DPAPI）"
Write-Host "  命令      : $($nodeCommand.Source) $repoRoot\scripts\backup.mjs"
Write-Host ''

if ($DryRun) {
    Write-Host '[dry-run] 只打印，不读取口令、不写凭据、不注册任务。实际动作：'
    Write-Host "  1) New-Item -ItemType Directory '$credentialDir'"
    Write-Host '  2) 交互读取数据库连接串与备份口令（SecureString）'
    Write-Host "  3) 凭据 pscustomobject | Export-Clixml -LiteralPath '$CredentialPath'"
    Write-Host "  4) icacls '$CredentialPath' /inheritance:r /grant:r `"$env:USERNAME`":(R,W)"
    Write-Host "  5) Register-ScheduledTask -TaskName '$TaskName' -Action (powershell.exe $actionArgs)"
    Write-Host "     -Trigger (New-ScheduledTaskTrigger -Daily -At $($triggerTime.ToString('HH:mm')))"
    Write-Host '     -Settings (StartWhenAvailable, MultipleInstances IgnoreNew)'
    Write-Host "     -Principal (UserId '$env:USERDOMAIN\$env:USERNAME', LogonType Interactive, RunLevel Limited)"
    exit 0
}

# 只有真正注册时才交互读取密钥；口令只进 DPAPI 凭据文件，不进命令行。
Write-Host '数据库连接串（postgres://user:pass@host:5432/db，口令可留空改用 PGPASSWORD 环境变量）：'
$dbUrlSecure = Read-Host -AsSecureString
$dbUrl = ConvertTo-PlainText -Secure $dbUrlSecure
if ([string]::IsNullOrWhiteSpace($dbUrl)) { throw '数据库连接串不能为空。' }

Write-Host '备份加密口令（≥8 位，建议 16 位以上随机串；丢失则备份不可恢复）：'
$backupPassword = Read-Host -AsSecureString
$passwordCheck = ConvertTo-PlainText -Secure $backupPassword
if ($passwordCheck.Length -lt 8) { throw '备份口令至少 8 位。' }
$passwordCheck = $null

$credential = [pscustomobject]@{
    Version        = 1
    CreatedAt      = (Get-Date).ToString('o')
    DatabaseUrl    = $dbUrlSecure
    BackupPassword = $backupPassword
    BackupDir      = $BackupDir
    Keep           = $Keep
    SourceLabel    = $SourceLabel
}

New-Item -ItemType Directory -Path $credentialDir -Force | Out-Null
$credential | Export-Clixml -LiteralPath $CredentialPath -Force
$dbUrl = $null

# 只允许当前用户读取凭据文件（DPAPI 之外再加一层 ACL）。
& icacls.exe $CredentialPath /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $actionArgs -WorkingDirectory $repoRoot
$trigger = New-ScheduledTaskTrigger -Daily -At $triggerTime
$settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description '双人学习每日加密备份（AES-256-GCM，保留最近 7 份）' -Force | Out-Null

Write-Host "已注册计划任务 $TaskName。"
Write-Host "立即试跑一次：Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "查看结果     ：Get-ScheduledTaskInfo -TaskName '$TaskName'"
Write-Host "暂停/恢复    ：Disable-ScheduledTask / Enable-ScheduledTask -TaskName '$TaskName'"
Write-Host "删除         ：Unregister-ScheduledTask -TaskName '$TaskName' -Confirm"
Write-Host '日志：%LOCALAPPDATA%\DuoStudy\logs\backup-*.log（不含口令）'
Write-Host "最近成功时间：$BackupDir\duo-study-backup-last-success.txt"