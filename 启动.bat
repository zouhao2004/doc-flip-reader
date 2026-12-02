@echo off
chcp 65001 >nul
title 文档翻页阅读器
cd /d "%~dp0"
where pwsh >nul 2>nul
if %errorlevel%==0 (
  pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0启动服务.ps1"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0启动服务.ps1"
)
if errorlevel 1 pause
