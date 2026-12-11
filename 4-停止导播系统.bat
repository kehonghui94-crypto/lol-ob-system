@echo off
chcp 65001 >nul
echo 正在停止英雄联盟赛事导播系统后台 (3500 端口)...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3500 " ^| findstr "LISTENING"') do (
    taskkill /F /PID %%a >nul 2>&1
)
echo 已彻底关闭导播后台服务。
timeout /t 2 >nul
