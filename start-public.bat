@echo off
chcp 65001 >nul
cd /d "%~dp0"
REM 如需设置家庭访问口令（防陌生人访问），取消下面这行前面的 REM 并改成你想要的数字：
REM set ACCESS_PIN=2580

set "NODE_BIN="
if exist "%~dp0runtime\node.exe" set "NODE_BIN=%~dp0runtime\node.exe"
if not defined NODE_BIN (
    where node >nul 2>&1 && set "NODE_BIN=node"
)
if not defined NODE_BIN (
    if exist "C:\Program Files\nodejs\node.exe" set "NODE_BIN=C:\Program Files\nodejs\node.exe"
)
if not defined NODE_BIN (
    if exist "D:\Program Files\nodejs\node.exe" set "NODE_BIN=D:\Program Files\nodejs\node.exe"
)

if not defined NODE_BIN (
    echo.
    echo [提示] 这台电脑尚未安装 Node.js！
    echo 请打开 PowerShell 运行: winget install OpenJS.NodeJS.LTS
    echo 或访问 https://nodejs.org/ 下载安装 LTS 版本后，重新双击运行。
    echo.
    pause
    exit /b 1
)

echo 正在启动宝宝喂养记录后台 + 公网 HTTPS 穿透...
"%NODE_BIN%" --no-warnings scripts\start-public.js
pause
