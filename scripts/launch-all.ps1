$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# 1. 自动提权为管理员运行（让 OBS 拥有与国服 ACE 同等权限，彻底解决游戏采集黑屏）
$currentPrincipal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$isAdmin = $currentPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $isAdmin) {
    Start-Process -FilePath "powershell.exe" -Verb RunAs -ArgumentList @(
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-File", "`"$PSCommandPath`""
    )
    exit 0
}

$rootDir = Split-Path -Parent $PSScriptRoot
Set-Location $rootDir

Write-Host "====================================================================" -ForegroundColor Cyan
Write-Host "  英雄联盟国服 专属 BP & OB 导播系统 (管理员一键全自动启动)" -ForegroundColor Cyan
Write-Host "  运行目录: $rootDir" -ForegroundColor Gray
Write-Host "====================================================================" -ForegroundColor Cyan

# 2. 自动查找 Node.js (优先使用内置绿色免安装 runtime\node.exe，朋友电脑无需安装 Node.js!)
$nodeBin = $null
$bundledNode = Join-Path $rootDir "runtime\node.exe"
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (Test-Path $bundledNode) {
    $nodeBin = $bundledNode
} elseif ($nodeCmd) {
    $nodeBin = $nodeCmd.Source
} elseif (Test-Path "C:\Program Files\nodejs\node.exe") {
    $nodeBin = "C:\Program Files\nodejs\node.exe"
} elseif (Test-Path "D:\nodejs\node.exe") {
    $nodeBin = "D:\nodejs\node.exe"
} elseif (Test-Path "E:\node.exe") {
    $nodeBin = "E:\node.exe"
}

if (-not $nodeBin) {
    Write-Host "[首次初始化] 未检测到本机 Node.js，正在从国内阿里云镜像自动下载绿色免安装运行环境 (~35秒)..." -ForegroundColor Yellow
    $rtDir = Join-Path $rootDir "runtime"
    if (-not (Test-Path $rtDir)) { New-Item -ItemType Directory -Path $rtDir -Force | Out-Null }
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri "https://registry.npmmirror.com/-/binary/node/v20.18.1/win-x64/node.exe" -OutFile $bundledNode -UseBasicParsing
        if (Test-Path $bundledNode) {
            $nodeBin = $bundledNode
            Write-Host "[成功] 绿色运行环境已就绪: $nodeBin" -ForegroundColor Green
        }
    } catch {}
}

if (-not $nodeBin) {
    Write-Host "[错误] 未找到 node.exe，请先安装 Node.js (https://nodejs.org/)！" -ForegroundColor Red
    Read-Host "按回车键退出"
    exit 1
}

# 3. 首次运行自动兜底：若 OBS 尚未导入本系统场景集合，自动补齐写入
$obsScenesDir = Join-Path $env:APPDATA "obs-studio\basic\scenes"
$obsSceneTarget = Join-Path $obsScenesDir "英雄联盟2026赛事导播.json"
$obsSceneSource = Join-Path $rootDir "OBS_Worlds26_一键导入场景集合.json"
if ((Test-Path $obsSceneSource) -and (-not (Test-Path $obsSceneTarget))) {
    if (-not (Test-Path $obsScenesDir)) {
        New-Item -ItemType Directory -Path $obsScenesDir -Force | Out-Null
    }
    Copy-Item -Path $obsSceneSource -Destination $obsSceneTarget -Force
    Write-Host "[自动配置] 已为本机 OBS 自动导入「英雄联盟2026赛事导播」场景集合！" -ForegroundColor Green
}

# 4. 清理旧的 3500 端口后台进程
$lines = netstat -ano | Select-String ":3500 " | Select-String "LISTENING"
foreach ($ln in $lines) {
    $parts = ($ln.ToString().Trim() -split '\s+')
    $pidVal = $parts[-1]
    if ($pidVal -match '^\d+$') {
        Stop-Process -Id ([int]$pidVal) -Force -ErrorAction SilentlyContinue
    }
}
Start-Sleep -Milliseconds 300

# 5. 启动本地导播服务 (最小化独立窗口，完全绿色免依赖)
Write-Host "[1/3] 正在启动本地导播服务 ($nodeBin)..." -ForegroundColor Yellow
Start-Process -FilePath $nodeBin -ArgumentList "server\index.js" -WorkingDirectory $rootDir -WindowStyle Minimized

# 等待 3500 端口就绪 (最多 8 秒)，确保 OBS 打开时浏览器源 100% 直连成功
$ready = $false
for ($i = 0; $i -lt 16; $i++) {
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:3500/api/state" -UseBasicParsing -TimeoutSec 1
        if ($resp.StatusCode -eq 200) {
            $ready = $true
            break
        }
    } catch {}
    Start-Sleep -Milliseconds 500
}

if ($ready) {
    Write-Host "[2/3] 导播后台 3500 端口已就绪，正在打开中控台..." -ForegroundColor Green
} else {
    Write-Host "[2/3] 导播后台正在初始化中，打开中控台..." -ForegroundColor Yellow
}
Start-Process "http://localhost:3500/"

# 6. 自动寻找本机 obs64.exe (支持官网版与多盘符 Steam 版，管理员权限直启防 ACE 黑屏)
$obsCandidates = @()
foreach ($regPath in @("HKLM:\SOFTWARE\OBS Studio", "HKLM:\SOFTWARE\WOW6432Node\OBS Studio")) {
    $regObs = (Get-ItemProperty $regPath -ErrorAction SilentlyContinue)."(default)"
    if ($regObs) {
        $obsCandidates += (Join-Path $regObs "bin\64bit\obs64.exe")
    }
}
foreach ($drive in @("C", "D", "E", "F")) {
    $obsCandidates += "${drive}:\Program Files\obs-studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\Program Files (x86)\obs-studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\obs-studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\Program Files (x86)\Steam\steamapps\common\OBS Studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\SteamLibrary\steamapps\common\OBS Studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\steam\steamapps\common\OBS Studio\bin\64bit\obs64.exe"
}

$obsExe = $null
foreach ($cand in $obsCandidates) {
    if ($cand -and (Test-Path $cand)) {
        $obsExe = $cand
        break
    }
}

if ($obsExe) {
    $runningObs = Get-Process obs64 -ErrorAction SilentlyContinue
    if ($runningObs) {
        Write-Host "[提示] 检测到已有 OBS 正在运行，正在重启为管理员版以防黑屏..." -ForegroundColor Yellow
        $runningObs | ForEach-Object { $_.CloseMainWindow() | Out-Null }
        Start-Sleep -Milliseconds 1200
        Get-Process obs64 -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 400
    }
    $obsBinDir = Split-Path -Parent $obsExe
    Write-Host "[3/3] 正在以管理员权限启动 OBS Studio (自动加载导播场景并开启虚拟摄像机): $obsExe" -ForegroundColor Green
    Start-Process -FilePath $obsExe -WorkingDirectory $obsBinDir -ArgumentList '--collection', '"英雄联盟2026赛事导播"', '--startvirtualcam'
} else {
    Write-Host "[警告] 未自动找到 obs64.exe，请先安装 OBS Studio，或手动右键 OBS 以管理员身份运行并选择场景集合「英雄联盟2026赛事导播」。" -ForegroundColor Yellow
    Read-Host "按回车键退出"
}

Start-Sleep -Seconds 2
