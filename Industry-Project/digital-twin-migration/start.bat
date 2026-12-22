@echo off
chcp 65001 >nul
setlocal

REM 智能仓储数字孪生 · 启动脚本（Windows）
REM 所有路径相对于本脚本所在目录解析，克隆到任意机器可直接运行。

set "ROOT=%~dp0"
set "VIEWER=%ROOT%viewer"

echo ========================================
echo   智能仓储数字孪生 · 本地服务
echo ========================================

REM 1) 检查 Node
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 Node.js，请安装 Node 20 或更高版本后重试。
  pause
  exit /b 1
)
for /f "tokens=*" %%v in ('node -v') do set "NODEV=%%v"
echo [信息] Node %NODEV%

REM 2) 检查依赖
if not exist "%VIEWER%\node_modules" (
  echo [提示] 首次运行需要安装依赖：
  echo        cd viewer ^&^& npm install
  echo.
  set /p ANS=现在安装吗？(Y/N):
  if /i "%ANS%"=="Y" (
    pushd "%VIEWER%"
    call npm install
    popd
  ) else (
    exit /b 1
  )
)

REM 3) 端口（DT_PORT 可覆盖，默认 4174）
if "%DT_PORT%"=="" set "DT_PORT=4174"
if "%DT_HOST%"=="" set "DT_HOST=127.0.0.1"

echo [信息] 监听 %DT_HOST%:%DT_PORT%
echo [信息] 打开 http://127.0.0.1:%DT_PORT%  (Ctrl+C 停止)
echo.

pushd "%VIEWER%"
node serve.mjs --port %DT_PORT% --host %DT_HOST%
popd

endlocal
