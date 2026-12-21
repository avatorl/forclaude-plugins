@echo off
rem Starts statusline.ps1 with PowerShell 7, or says what is missing. For setups that call a .cmd file.
where pwsh.exe >nul 2>nul
if errorlevel 1 (
    echo Claude Code status line requires PowerShell 7 or later. 1>&2
    exit /b 1
)
pwsh.exe -NoLogo -NoProfile -File "%~dp0statusline.ps1"
