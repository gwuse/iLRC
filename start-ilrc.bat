@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 iLRC 本地歌词与字幕工作台...
node bin\ilrc.mjs serve --port 8080 --open
pause
