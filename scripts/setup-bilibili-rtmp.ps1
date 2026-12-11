$ErrorActionPreference = 'SilentlyContinue'

Write-Host "====================================================================" -ForegroundColor Cyan
Write-Host "  B站 (Bilibili) -> OBS 直接推流 一键配置向导" -ForegroundColor Cyan
Write-Host "====================================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "正在为你打开 B 站开播设置网页..." -ForegroundColor Yellow
Write-Host "（若网页提示「暂不支持第三方推流」，请直接关闭本窗口，" -ForegroundColor Gray
Write-Host "  使用「一键启动导播与OBS.bat」自动开启的 OBS Virtual Camera 接入直播姬即可！）" -ForegroundColor Gray
Write-Host ""

Start-Process "https://link.bilibili.com/p/center/index#/my-room/start-live"

$server = Read-Host "1) 请粘贴 B 站【服务器地址】(例如 rtmp://live-push.bilivideo.com/live-bvc/)"
if ([string]::IsNullOrWhiteSpace($server)) {
    Write-Host "已取消配置。" -ForegroundColor Yellow
    Start-Sleep -Seconds 2
    exit 0
}

$key = Read-Host "2) 请粘贴 B 站【串流密钥 / 推流码】"
if ([string]::IsNullOrWhiteSpace($key)) {
    Write-Host "已取消配置。" -ForegroundColor Yellow
    Start-Sleep -Seconds 2
    exit 0
}

$profilesRoot = Join-Path $env:APPDATA "obs-studio\basic\profiles"
if (-not (Test-Path $profilesRoot)) {
    Write-Host "[错误] 未找到 OBS 配置文件目录: $profilesRoot" -ForegroundColor Red
    Read-Host "按回车键退出"
    exit 1
}

$targetProfiles = Get-ChildItem -Path $profilesRoot -Directory
if (-not $targetProfiles) {
    Write-Host "[错误] OBS profiles 下无可用配置文件。" -ForegroundColor Red
    Read-Host "按回车键退出"
    exit 1
}

$serviceObj = [ordered]@{
    type     = "rtmp_custom"
    settings = [ordered]@{
        server = $server.Trim()
        key    = $key.Trim()
    }
}
$jsonText = $serviceObj | ConvertTo-Json -Depth 4

foreach ($prof in $targetProfiles) {
    $svcPath = Join-Path $prof.FullName "service.json"
    [System.IO.File]::WriteAllText($svcPath, $jsonText, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "[成功] 已写入 OBS 推流配置: $svcPath" -ForegroundColor Green
}

Write-Host ""
Write-Host "配置完成！请重新启动 OBS，直接点击右下角【开始直播】即可推流至 B 站。" -ForegroundColor Cyan
Read-Host "按回车键关闭窗口"
