#Requires -Version 5.1
<#
.SYNOPSIS
    计划任务的实际运行体：把 DPAPI 凭据解密到进程环境变量，调用 scripts/backup.mjs，然后立即清除。

.DESCRIPTION
    - 凭据文件由 ops/Install-BackupTask.ps1 用 Export-Clixml 生成，只有当前 Windows 用户能解密。
    - 数据库口令/备份口令只存在于本次进程的环境变量里，不写命令行、不写日志、不写仓库。
    - 无论成功失败都在 finally 中清除环境变量并置空内存中的明文变量。
    - 退出码沿用 scripts/backup.mjs：0 成功；1 备份失败；2 配置错误。

.PARAMETER CredentialPath
    Install-BackupTask.ps1 生成的凭据文件路径。

.PARAMETER RepoRoot
    仓库根目录，默认本脚本上一级。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Run-BackupTask.ps1
#>
[CmdletBinding()]
param(
    [string]$CredentialPath = (Join-Path $env:LOCALAPPDATA 'DuoStudy\backup-credential.xml'),

    [string]$RepoRoot = '',

    [string]$LogDir = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($LogDir)) {
    $LogDir = Join-Path $env:LOCALAPPDATA 'DuoStudy\logs'
}

function ConvertTo-PlainText {
    param([Parameter(Mandatory = $true)][Security.SecureString]$Secure)
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

# $PSScriptRoot 在参数默认值里可能为空（Windows PowerShell 5.1 用 -File 启动时），
# 所以仓库根在函数体内兜底解析。
if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $scriptDir = $PSScriptRoot
    if ([string]::IsNullOrWhiteSpace($scriptDir)) { $scriptDir = Split-Path -Parent $PSCommandPath }
    $RepoRoot = Split-Path -Parent $scriptDir
}

$scriptPath = Join-Path $RepoRoot 'scripts\backup.mjs'
if (-not (Test-Path -LiteralPath $scriptPath)) {
    Write-Error "找不到 $scriptPath"
    exit 2
}
if (-not (Test-Path -LiteralPath $CredentialPath)) {
    Write-Error "找不到凭据文件 $CredentialPath，请先运行 ops\Install-BackupTask.ps1"
    exit 2
}

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$logFile = Join-Path $LogDir ('backup-{0}.log' -f (Get-Date -Format 'yyyyMMdd'))

$exitCode = 1
$credential = $null
$dbUrl = $null
$backupPassword = $null

try {
    $credential = Import-Clixml -LiteralPath $CredentialPath
    if ($credential.PSObject.Properties.Name -notcontains 'BackupPassword') {
        throw '凭据文件格式不正确（缺少 BackupPassword），请重新运行 Install-BackupTask.ps1'
    }
    $dbUrl = ConvertTo-PlainText -Secure $credential.DatabaseUrl
    $backupPassword = ConvertTo-PlainText -Secure $credential.BackupPassword

    # 只在这个进程的环境里生效；子进程继承，父进程/系统环境不变。
    $env:BACKUP_DATABASE_URL = $dbUrl
    $env:BACKUP_PASSWORD = $backupPassword
    $env:BACKUP_DIR = [string]$credential.BackupDir
    $env:BACKUP_KEEP = [string]$credential.Keep
    if (-not [string]::IsNullOrWhiteSpace([string]$credential.SourceLabel)) {
        $env:BACKUP_SOURCE_LABEL = [string]$credential.SourceLabel
    }

    $dbUrl = $null
    $backupPassword = $null

    "[$(Get-Date -Format 'o')] 开始每日备份" | Out-File -LiteralPath $logFile -Append -Encoding utf8
    # 原生命令往 stderr 写不算 PowerShell 异常：这里降级错误处理，把两路输出都记进日志。
    $nodeSucceeded = $false
    $previousErrorAction = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $nodeOutput = & node $scriptPath 2>&1
        $nodeSucceeded = $true
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousErrorAction
    }
    foreach ($line in @($nodeOutput)) {
        $text = [string]$line
        $text | Out-File -LiteralPath $logFile -Append -Encoding utf8
        Write-Host $text
    }
    if (-not $nodeSucceeded) { $exitCode = 1 }
    "[$(Get-Date -Format 'o')] 结束，退出码 $exitCode" | Out-File -LiteralPath $logFile -Append -Encoding utf8
}
catch {
    $message = "备份任务异常：$($_.Exception.Message)"
    Write-Error $message
    "[$(Get-Date -Format 'o')] $message" | Out-File -LiteralPath $logFile -Append -Encoding utf8
    $exitCode = 1
}
finally {
    foreach ($name in @('BACKUP_DATABASE_URL', 'BACKUP_PASSWORD', 'BACKUP_SOURCE_LABEL', 'BACKUP_KEEP', 'BACKUP_DIR')) {
        Remove-Item -Path ("Env:" + $name) -ErrorAction SilentlyContinue
    }
    $dbUrl = $null
    $backupPassword = $null
    $credential = $null
}

exit $exitCode