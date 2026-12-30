@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where go >nul 2>&1
if errorlevel 1 (
    echo [错误] 未检测到 Go，请先安装并加入 PATH。
    pause
    exit /b 1
)

echo [构建] 正在编译 color-receiver.exe (-trimpath -ldflags="-s -w")...
go build -trimpath -ldflags="-s -w" -o color-receiver.exe .
if errorlevel 1 (
    echo [错误] 构建失败。
    pause
    exit /b 1
)

for %%F in (color-receiver.exe) do echo [完成] %%~fF (%%~zF bytes)
pause
