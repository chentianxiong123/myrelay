# Windows

文件：
- `install-runner.ps1`：复制 `bun.exe` → `bin\myrelay.exe`（进程名为 `myrelay`）
- `run-myrelay.bat`：前台运行
- `install-service.ps1`：使用 NSSM 注册 Windows 服务

## 前置

- 安装 Bun（PowerShell）：
  ```powershell
  powershell -c "irm bun.sh/install.ps1 | iex"
  ```
- 安装 git；如需后台服务，安装 [NSSM](https://nssm.cc/) 并把 `nssm.exe` 加入 PATH

## 安装与构建

```powershell
git clone git@github.com:chentianxiong123/myrelay.git
cd myrelay
bun install
cd web; bun install; bun run build; cd ..
```

## 配置 `config.json`

```powershell
Copy-Item config.example.json config.json
notepad config.json
```

常用字段同 Linux/macOS：`bind`（容器/对外需 `0.0.0.0`）、`port`（默认 8787）、`token`、`panelLogin`/`panelPassword`、`logLevel`、`quotaRules`。
`config.json` 含密钥，不要提交 git；建议限制文件权限。

## 创建 myrelay.exe

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install-runner.ps1
# 生成 bin\myrelay.exe
```

## 运行

前台：

```powershell
bin\myrelay.exe run src\index.ts
# 或 deploy\windows\run-myrelay.bat
```

## 安装 Windows 服务（NSSM）

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1
Get-Service myrelay
Start-Service myrelay
```

脚本会执行：
- `nssm install myrelay bin\myrelay.exe`
- AppParameters = `run src\index.ts`
- AppDirectory = 仓库根目录
- 日志 = `bridge.log` / `bridge.err.log`
- 启动类型 = 自动，退出自动重启

## 日常操作

```powershell
Start-Service myrelay
Stop-Service myrelay
Restart-Service myrelay
Get-Service myrelay
Get-Content bridge.log -Wait
```

## 验证

```powershell
Invoke-WebRequest http://127.0.0.1:8787/health
```

面板 `http://<主机>:8787/panel`。

## 升级

```powershell
git pull --ff-only origin main
bun install
cd web; bun install; bun run build; cd ..
Restart-Service myrelay
```

## 备份与 CLI

```powershell
# 备份可用 git bash / WSL 运行 scripts/backup.sh，或手动复制 config.json + logs
bun run myrelay status
bun run myrelay logs system 20
```

## 卸载服务

```powershell
Stop-Service myrelay
nssm remove myrelay confirm
```

## 排障与安全

- 服务起不来：`Get-Content bridge.err.log -Tail 100`
- 端口被占：改 `config.json` 的 `port`
- 对外监听：`bind` 改 `0.0.0.0` 并放行 Windows 防火墙对应端口（`New-NetFirewallRule`）
- `config.json` 含 token/密钥，勿外传；面板不要直接暴露公网
