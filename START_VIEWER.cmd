@echo off
setlocal
cd /d "%~dp0Industry-Project\digital-twin-migration\viewer"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.6+ is required. Install Node.js and retry.
  pause
  exit /b 1
)
node -e "const v=process.versions.node.split('.').map(Number);if(v[0]<22||(v[0]===22&&v[1]<6)){console.error('Node.js 22.6+ is required (current '+process.versions.node+'). serve.mjs imports .ts directly, which older Node cannot strip.');process.exit(1)}" || (
  pause
  exit /b 1
)
if /I "%~1"=="--static" (
  echo --static 已移除：静态模式曾指向不存在的 serve-public.mjs，且会绕过协议环。
  echo 请直接运行：node serve.mjs [--auto] [--port 4174]
  exit /b 2
)
node serve.mjs %*
