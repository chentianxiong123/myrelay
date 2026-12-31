# 创建 bin\myrelay.exe（复制 bun.exe），让进程名显示为 myrelay 而不是 bun。
# 用法：powershell -ExecutionPolicy Bypass -File deploy\windows\install-runner.ps1
param([string]$BunPath = "bun.exe")
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$binDir = Join-Path $root "bin"
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
$cmd = Get-Command $BunPath -ErrorAction SilentlyContinue
if (-not $cmd) { throw "找不到 bun.exe；先安装 bun 或用 -BunPath 指定 bun.exe 完整路径" }
$target = Join-Path $binDir "myrelay.exe"
Copy-Item $cmd.Source $target -Force
Write-Host "已创建 $target（myrelay.exe）"
