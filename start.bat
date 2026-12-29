@echo off
chcp 65001 >nul
cd /d "%~dp0"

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
    echo.
    echo 请任选一种方式解决：
    echo   方式 1（推荐）：打开 PowerShell 运行下面这行命令自动安装：
    echo     winget install OpenJS.NodeJS.LTS
    echo   方式 2：打开浏览器访问 https://nodejs.org/ 下载安装 LTS 版本
    echo   方式 3（免安装）：把别的电脑上的 node.exe 复制到本目录的 runtime\node.exe
    echo.
    echo 安装完成后，重新双击本脚本即可启动。
    echo.
    pause
    exit /b 1
)

echo 正在启动宝宝喂养记录后台...
"%NODE_BIN%" --no-warnings server.js
pause
