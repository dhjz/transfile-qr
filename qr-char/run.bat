@echo off
chcp 65001 >nul
setlocal
title 字符矩阵（模板匹配）离线编码 (生成 _ch.png)

set "ROOT=%~dp0"
set "SERVER=%ROOT%server.js"

where node >nul 2>&1
if errorlevel 1 (
    echo [错误] 未检测到 Node.js，请先安装并加入 PATH。
    pause
    exit /b 1
)

if "%~1"=="" (
    echo [用法] 请把要编码的文件拖到本 run.bat 图标上，直接按 config.js 生成 _ch.png 与 _ch.txt！
    echo [配置] %ROOT%config.js
    pause
    exit /b 1
)

set "TARGET=%~1"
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

cd /d "%ROOT%"
echo [目标文件] "%TARGET%"
echo [配置文件] "%ROOT%config.js"
echo.
node "%SERVER%" "%TARGET%"
if errorlevel 1 (
    echo.
    echo [失败] 请检查上方错误提示（可调整 config.js 中的 cols / ecc / scale 参数）。
)
echo.
pause
