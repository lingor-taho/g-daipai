@echo off
setlocal
set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
set "DEST=%LOCALAPPDATA%\g-daipai\JapanPost"
if not exist "%DEST%\" mkdir "%DEST%"
if not exist "%DEST%\" goto failed
"%CSC%" /nologo /codepage:65001 /target:exe /out:"%DEST%\PostageLogin.exe" /reference:System.Security.dll /reference:System.Web.Extensions.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll "%~dp0scripts\PostageLogin.cs"
if errorlevel 1 goto failed
"%DEST%\PostageLogin.exe" --setup
if errorlevel 1 goto failed
exit /b 0
:failed
echo Setup failed. Check .NET Framework 4.x and file permissions.
pause
exit /b 1
