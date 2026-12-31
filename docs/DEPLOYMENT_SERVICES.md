# 进程名与多平台守护脚本

## 进程名：显示 `myrelay` 而不是 `bun`

Bun 不支持 `process.title`，`exec -a` 也只改命令行参数；实测 Linux 下
**用名为 `myrelay` 的 symlink 指向 bun 二进制**，`/proc/<pid>/comm` 和 `ps` 都会显示 `myrelay`。

```bash
# Linux / macOS
./scripts/install-runner.sh
# 等价于 ln -s "$(readlink -f "$(command -v bun)")" /usr/local/bin/myrelay
```

之后用 `/usr/local/bin/myrelay run src/index.ts` 启动，进程名就是 `myrelay`。

Windows：

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install-runner.ps1
# 复制 bun.exe -> bin\myrelay.exe，之后用 bin\myrelay.exe run src/index.ts
```

## supervisor（Linux）

文件：`deploy/supervisor/myrelay.conf`

```bash
sudo cp deploy/supervisor/myrelay.conf /etc/supervisor/conf.d/myrelay.conf
sudo supervisorctl reread
sudo supervisorctl update
```

## systemd（Linux）

文件：`deploy/systemd/myrelay.service`

```bash
sudo cp deploy/systemd/myrelay.service /etc/systemd/system/myrelay.service
# 按实际路径/用户修改 WorkingDirectory、ExecStart、User
sudo systemctl daemon-reload
sudo systemctl enable --now myrelay
sudo systemctl status myrelay
```

## launchd（macOS）

文件：`deploy/launchd/com.myrelay.gateway.plist`

```bash
mkdir -p /opt/myrelay/logs
cp deploy/launchd/com.myrelay.gateway.plist ~/Library/LaunchAgents/com.myrelay.gateway.plist
launchctl load -w ~/Library/LaunchAgents/com.myrelay.gateway.plist
# 如果装在 /usr/local/opt/myrelay，改 plist 里的 WorkingDirectory 和路径
```

## Windows

文件：
- `deploy/windows/install-runner.ps1`：复制 bun.exe → `bin\myrelay.exe`
- `deploy/windows/run-myrelay.bat`：前台直接运行
- `deploy/windows/install-service.ps1`：用 NSSM 注册为 Windows 服务（需要 nssm.exe 在 PATH）

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install-runner.ps1
powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1
```

## 启停脚本

```bash
./scripts/start.sh
./scripts/stop.sh
./scripts/restart.sh
```

Linux 优先 supervisor/systemd；没有服务管理器时用 `logs/myrelay.pid` 精确启停。
