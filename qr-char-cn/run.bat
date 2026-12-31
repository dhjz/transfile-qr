@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if "%~1"=="" (
  echo 用法：将任意文件直接拖到本图标上，按 config.js 生成 ^<原文件名^>_cnm.html 与 _cnm.txt
  echo 命令行：node server.js ^<文件路径^> [--ecc light^|medium^|none] [--cell 16] [--cols auto]
  pause
  exit /b 1
)

node server.js "%~1"
if errorlevel 1 (
  echo.
  echo [失败] 请检查上方错误提示。
  pause
  exit /b 1
)
echo.
pause
