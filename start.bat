@echo off
setlocal EnableExtensions
cd /d "%~dp0"

title ReadFlow 启动脚本
echo ============================================
echo   ReadFlow 启动脚本（开发模式：pnpm tauri dev）
echo ============================================
echo.

rem --- 检查 Node.js ---
where node >nul 2>nul
if not errorlevel 1 goto check_pnpm
echo [错误] 未检测到 Node.js，请先安装 Node.js 22 或更高版本：
echo        https://nodejs.org/
goto fail

:check_pnpm
rem --- 确定包管理器：优先 pnpm，其次 corepack pnpm ---
set "PM=pnpm"
where pnpm >nul 2>nul
if not errorlevel 1 goto check_cargo
where corepack >nul 2>nul
if not errorlevel 1 goto use_corepack
echo [错误] 未检测到 pnpm 或 corepack，请先执行：npm install -g pnpm
goto fail

:use_corepack
echo [提示] 未检测到 pnpm，将使用 corepack pnpm。
set "PM=corepack pnpm"

:check_cargo
rem --- 检查 Rust 工具链 ---
where cargo >nul 2>nul
if not errorlevel 1 goto check_deps
echo [错误] 未检测到 Rust 工具链（cargo），请先安装：https://rustup.rs/
goto fail

:check_deps
rem --- 首次运行自动安装依赖 ---
if exist "node_modules" goto launch
echo [提示] 未检测到 node_modules，正在安装依赖，请稍候...
%PM% install
if errorlevel 1 goto fail

:launch
echo.
echo [启动] 正在启动 ReadFlow，首次编译 Rust 可能需要几分钟...
echo        关闭本窗口或按 Ctrl+C 可停止运行。
echo.
%PM% tauri dev
if errorlevel 1 goto fail

echo.
echo [完成] 已退出开发模式。
pause
exit /b 0

:fail
echo.
echo [失败] 启动过程中出现问题，请根据上方提示排查后重新双击运行。
pause
exit /b 1
