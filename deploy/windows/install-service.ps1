# 用 NSSM 注册 Windows 服务（需先安装 nssm 并加入 PATH）。
# 用法：powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1
param(
  [string]$ServiceName = "myrelay",
  [string]$Nssm = "nssm.exe"
)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$exe = Join-Path $root "bin\myrelay.exe"
if (-not (Test-Path $exe)) {
  & (Join-Path $PSScriptRoot "install-runner.ps1")
}
$nssmCmd = Get-Command $Nssm -ErrorAction SilentlyContinue
if (-not $nssmCmd) { throw "找不到 NSSM（nssm.exe）。请先下载 NSSM 并把 nssm.exe 加入 PATH。" }
$nssmExe = $nssmCmd.Source
& $nssmExe install $ServiceName $exe
& $nssmExe set $ServiceName AppParameters "run src/index.ts"
& $nssmExe set $ServiceName AppDirectory $root
& $nssmExe set $ServiceName AppStdout (Join-Path $root "bridge.log")
& $nssmExe set $ServiceName AppStderr (Join-Path $root "bridge.err.log")
& $nssmExe set $ServiceName Start SERVICE_AUTO_START
& $nssmExe set $ServiceName AppExit Default Restart
Start-Service $ServiceName
Write-Host "服务 $ServiceName 已安装并启动（进程名 myrelay.exe）"
