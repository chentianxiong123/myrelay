# supervisor（Linux）

文件：`myrelay.conf`

```bash
# 1. 创建名为 myrelay 的运行时链接（进程名 myrelay 而不是 bun）
./scripts/install-runner.sh

# 2. 安装 supervisor 配置
sudo cp deploy/supervisor/myrelay.conf /etc/supervisor/conf.d/myrelay.conf
sudo supervisorctl reread
sudo supervisorctl update
sudo supervisorctl status myrelay
```

- 日志：`/opt/myrelay/bridge.log` / `bridge.err.log`
- 改端口/目录：编辑 `myrelay.conf` 里的 `directory` 与 `command`
- 重新加载配置：`sudo supervisorctl restart myrelay`
