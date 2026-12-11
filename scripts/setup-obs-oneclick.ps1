$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$rootDir = Split-Path -Parent $PSScriptRoot
$sceneSrc = Join-Path $rootDir "OBS_Worlds26_一键导入场景集合.json"

Write-Host "====================================================================" -ForegroundColor Cyan
Write-Host "  英雄联盟 2026 赛事导播系统 — OBS 一键自动配置向导" -ForegroundColor Cyan
Write-Host "====================================================================" -ForegroundColor Cyan
Write-Host ""

if (-not (Test-Path $sceneSrc)) {
    Write-Host "[错误] 未找到场景集合文件: $sceneSrc" -ForegroundColor Red
    Read-Host "按回车键退出"
    exit 1
}

# 1. 若 OBS 正在运行，先安全关闭，防止 OBS 退出时覆盖新写入的场景集合
$runningObs = Get-Process obs64 -ErrorAction SilentlyContinue
if ($runningObs) {
    Write-Host "[1/3] 检测到 OBS 正在运行，正在安全关闭以便写入最新场景配置..." -ForegroundColor Yellow
    $runningObs | ForEach-Object { $_.CloseMainWindow() | Out-Null }
    Start-Sleep -Milliseconds 1500
    Get-Process obs64 -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 400
} else {
    Write-Host "[1/3] 检查 OBS 运行状态: 未运行，可直接写入配置。" -ForegroundColor Green
}

# 2. 写入 OBS 场景集合至 %APPDATA%\obs-studio\basic\scenes\
$obsAppData = Join-Path $env:APPDATA "obs-studio"
$scenesDir  = Join-Path $obsAppData "basic\scenes"
$profilesDir = Join-Path $obsAppData "basic\profiles"

if (-not (Test-Path $scenesDir)) {
    New-Item -ItemType Directory -Path $scenesDir -Force | Out-Null
}
if (-not (Test-Path $profilesDir)) {
    New-Item -ItemType Directory -Path $profilesDir -Force | Out-Null
}

$sceneDst = Join-Path $scenesDir "英雄联盟2026赛事导播.json"
Copy-Item -Path $sceneSrc -Destination $sceneDst -Force
Write-Host "[2/3] 已自动导入 OBS 场景集合: $sceneDst" -ForegroundColor Green

# 3. 写入/确保 1920x1080 60fps 赛事标准配置文件 (Profile)
$profDir = Join-Path $profilesDir "英雄联盟2026赛事导播"
if (-not (Test-Path $profDir)) {
    New-Item -ItemType Directory -Path $profDir -Force | Out-Null
}
$basicIniPath = Join-Path $profDir "basic.ini"
if (-not (Test-Path $basicIniPath)) {
    $iniContent = @"
[General]
Name=英雄联盟2026赛事导播

[Video]
BaseCX=1920
BaseCY=1080
OutputCX=1920
OutputCY=1080
FPSType=0
FPSCommon=60
ScaleType=bicubic

[Output]
Mode=Simple

[SimpleOutput]
VBitrate=6000
ABitrate=160
StreamEncoder=nvenc
RecFormat2=mkv
"@
    [System.IO.File]::WriteAllText($basicIniPath, $iniContent, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "[3/3] 已创建 1080p 60帧 专属 OBS 配置文件: $profDir" -ForegroundColor Green
} else {
    Write-Host "[3/3] 检测到已有专属 OBS 配置文件，已保留您的自定义画质/推流设置。" -ForegroundColor Green
}

# 4. 检测本机是否已安装 OBS Studio
$obsCandidates = @()
foreach ($regPath in @("HKLM:\SOFTWARE\OBS Studio", "HKLM:\SOFTWARE\WOW6432Node\OBS Studio")) {
    $regVal = (Get-ItemProperty $regPath -ErrorAction SilentlyContinue)."(default)"
    if ($regVal) { $obsCandidates += (Join-Path $regVal "bin\64bit\obs64.exe") }
}
foreach ($drive in @("C", "D", "E", "F")) {
    $obsCandidates += "${drive}:\Program Files\obs-studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\Program Files (x86)\obs-studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\obs-studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\Program Files (x86)\Steam\steamapps\common\OBS Studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\SteamLibrary\steamapps\common\OBS Studio\bin\64bit\obs64.exe"
    $obsCandidates += "${drive}:\steam\steamapps\common\OBS Studio\bin\64bit\obs64.exe"
}

$foundObs = $null
foreach ($c in $obsCandidates) {
    if ($c -and (Test-Path $c)) { $foundObs = $c; break }
}

Write-Host ""
if ($foundObs) {
    Write-Host "已检测到本机 OBS Studio: $foundObs" -ForegroundColor Cyan
    Write-Host "配置全部完成！接下来直接双击【2-一键启动导播与OBS.bat】即可开播！" -ForegroundColor Green
} else {
    Write-Host "[提示] 场景集合已提前为您写好，但尚未检测到 OBS Studio 安装程序。" -ForegroundColor Yellow
    Write-Host "请先前往官网下载并安装 OBS Studio: https://obsproject.com/zh-cn/download" -ForegroundColor Yellow
    Write-Host "安装完成后，直接双击【2-一键启动导播与OBS.bat】即可自动加载全套导播场景！" -ForegroundColor Green
}
Write-Host ""
Read-Host "按回车键关闭窗口"
