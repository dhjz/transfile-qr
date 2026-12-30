@echo off
chcp 65001 >nul
setlocal
title 离线动态发码服务

set "ROOT=%~dp0"
set "SERVER=%ROOT%sender\server.js"

if not exist "%SERVER%" (
    echo [错误] 找不到发码端脚本: "%SERVER%"
    pause
    exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
    echo [错误] 未检测到 Node.js，请先安装并加入 PATH。
    pause
    exit /b 1
)

if "%~1"=="" (
    set "TARGET=%ROOT%sender\test.bin"
    echo [提示] 未拖入文件，使用默认测试文件: sender\test.bin
    echo [提示] 以后可直接将任意文件拖到此 run.bat 图标上启动。
    echo.
) else (
    set "TARGET=%~1"
)

if not exist "%TARGET%" (
    echo [错误] 文件不存在: "%TARGET%"
    pause
    exit /b 1
)

set "ATTR="
for %%A in ("%TARGET%") do set "ATTR=%%~aA"
if /i "%ATTR:~0,1%"=="d" (
    echo [错误] 请拖入单个文件，而不是文件夹。
    pause
    exit /b 1
)

echo [目标文件] "%TARGET%"
echo.

node "%SERVER%" "%TARGET%"
if errorlevel 1 (
    echo.
    echo [异常退出] 服务已停止。
    pause
)
