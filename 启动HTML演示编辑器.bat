@echo off
chcp 65001 >nul
setlocal
set "APP=%~dp0html_ppt_editor.py"

where python >nul 2>nul
if errorlevel 1 (
  echo [错误] 没有找到 python，请先安装 Python 3.10 或更高版本，并勾选 Add Python to PATH。
  pause
  exit /b 1
)

if "%~1"=="" goto ask
echo 正在用指定路径启动：%~1
python "%APP%" %*
goto done

:ask
python "%APP%"

:done
if errorlevel 1 pause
endlocal
