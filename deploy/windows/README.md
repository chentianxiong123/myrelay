# Windows

文件：
- `install-runner.ps1`：复制 bun.exe → `bin\myrelay.exe`，让进程名为 myrelay
- `run-myrelay.bat`：前台直接运行
- `install-service.ps1`：用 NSSM 注册 Windows 服务

```powershell
cd <repo>
powershell -ExecutionPolicy Bypass -File deploy\windows\install-runner.ps1
powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1
```

- 服务安装需要 `nssm.exe` 在 PATH 中（也可 `-Nssm C:\tools\nssm.exe`）
- 日志：`bridge.log` / `bridge.err.log`
- 前台运行：`deploy\windows\run-myrelay.bat`
