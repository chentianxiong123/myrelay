@echo off
setlocal
cd /d "%~dp0\..\.."
if exist "%~dp0\..\..\bin\myrelay.exe" (
  "%~dp0\..\..\bin\myrelay.exe" run src\index.ts
) else (
  bun run src\index.ts
)
endlocal
