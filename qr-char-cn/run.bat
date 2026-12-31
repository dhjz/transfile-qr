@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if "%~1"=="" (
  echo 用法：将任意文件直接拖到本图标上，按 config.js 统一生成到 ^<原文件名^>/ 目录（1~n.png / _cnm.html / _cnm.txt）
  echo 命令行：node server.js ^<文件路径^> [--dict std^|sparse] [--ecc light^|medium^|none] [--cell 16] [--cols auto] [--border black^|gray^|none]
  pause
  exit /b 1
)

node server.js "%~1"
if errorlevel 1 (
  echo [失败] 请检查上方错误提示。
  pause
  exit /b 1
)
