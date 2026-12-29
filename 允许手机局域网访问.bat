@echo off
chcp 65001 >nul

:: 自动检查管理员权限，如未提权则弹出 Windows UAC 确认框
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo 正在请求管理员权限以放行 Windows 防火墙 3000 端口...
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

echo.
echo ==================================================
echo   正在配置 Windows 防火墙（放行 TCP 3000 端口）...
echo ==================================================
echo.

powershell -NoProfile -Command ^
  "$rule = Get-NetFirewallRule -DisplayName 'BabyFeeding-3000' -ErrorAction SilentlyContinue; " ^
  "if ($rule) { Remove-NetFirewallRule -DisplayName 'BabyFeeding-3000' }; " ^
  "New-NetFirewallRule -DisplayName 'BabyFeeding-3000' -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Any | Out-Null; " ^
  "Write-Host '  [成功] 已放行 TCP 3000 端口入站访问！' -ForegroundColor Green"

echo.
echo ==================================================
echo   配置完成！只需执行一次，以后不用再运行本脚本。
echo.
echo   接下来手机访问步骤：
echo     1. 断开 Cisco AnyConnect 公司 VPN
echo     2. 双击运行本目录下的 start.bat
echo     3. 手机连接同一个家里 Wi-Fi，打开终端显示的
echo        http://192.168.x.x:3000 链接即可！
echo ==================================================
echo.
pause
