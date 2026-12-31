# systemd（Linux）

文件：`myrelay.service`

```bash
./scripts/install-runner.sh
sudo cp deploy/systemd/myrelay.service /etc/systemd/system/myrelay.service
sudo systemctl daemon-reload
sudo systemctl enable --now myrelay
sudo systemctl status myrelay
```

服务默认：
- 工作目录 `/opt/myrelay`
- 启动命令 `/usr/local/bin/myrelay run src/index.ts`
- 日志走 journald（`journalctl -u myrelay -f`）

如果部署路径/运行用户不同，修改 unit 里的 `WorkingDirectory`、`ExecStart`、`User`。
