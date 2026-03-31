@echo off
setlocal EnableDelayedExpansion
title TabFlow Companion Installer

echo.
echo  ╔══════════════════════════════════════════╗
echo  ║   TabFlow Companion — Windows Installer  ║
echo  ╚══════════════════════════════════════════╝
echo.

:: Check Python
python --version >nul 2>&1
if errorlevel 1 (
    echo  [ERROR] Python not found. Please install Python 3.8+ from https://python.org
    pause
    exit /b 1
)
echo  [OK] Python found

:: Install pywin32 (for native Win32 window control)
echo  [..] Installing pywin32...
pip install pywin32 --quiet
if errorlevel 1 (
    echo  [WARN] pywin32 install failed — will use PowerShell fallback
) else (
    echo  [OK] pywin32 installed
)

:: Copy companion to AppData
set "DEST=%APPDATA%\TabFlow"
if not exist "%DEST%" mkdir "%DEST%"
copy /Y "%~dp0tabflow_companion.py" "%DEST%\tabflow_companion.py" >nul
echo  [OK] Companion copied to %DEST%

:: Create a startup batch that can be double-clicked
set "LAUNCHER=%DEST%\start_tabflow.bat"
(
    echo @echo off
    echo title TabFlow Companion
    echo python "%DEST%\tabflow_companion.py"
    echo pause
) > "%LAUNCHER%"
echo  [OK] Launcher created: %LAUNCHER%

:: Ask about auto-start
echo.
set /p AUTOSTART="  Start companion automatically with Windows? (y/n): "
if /i "!AUTOSTART!"=="y" (
    :: Add to startup via registry
    reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" ^
        /v "TabFlowCompanion" ^
        /t REG_SZ ^
        /d "pythonw \"%DEST%\tabflow_companion.py\"" ^
        /f >nul
    echo  [OK] Added to Windows startup
)

:: Create desktop shortcut
set "SHORTCUT=%USERPROFILE%\Desktop\TabFlow Companion.lnk"
powershell -Command "$s=(New-Object -COM WScript.Shell).CreateShortcut('%SHORTCUT%'); $s.TargetPath='python'; $s.Arguments='\"%DEST%\tabflow_companion.py\"'; $s.WorkingDirectory='%DEST%'; $s.Save()" 2>nul
echo  [OK] Desktop shortcut created

echo.
echo  ═══════════════════════════════════════════════
echo   Installation complete!
echo.
echo   To start the companion:
echo     • Double-click "TabFlow Companion" on desktop, OR
echo     • Run: python "%DEST%\tabflow_companion.py"
echo.
echo   Then open Chrome and click the TabFlow extension icon.
echo   The App Switch card will show "Companion online".
echo  ═══════════════════════════════════════════════
echo.
set /p START_NOW="  Start companion now? (y/n): "
if /i "!START_NOW!"=="y" (
    start "TabFlow Companion" python "%DEST%\tabflow_companion.py"
)
pause
