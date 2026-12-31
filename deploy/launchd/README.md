# launchd（macOS）

文件：`com.myrelay.gateway.plist`

```bash
./scripts/install-runner.sh
cp deploy/launchd/com.myrelay.gateway.plist ~/Library/LaunchAgents/
launchctl load -w ~/Library/LaunchAgents/com.myrelay.gateway.plist
launchctl list | grep myrelay
```

- 默认路径 `/opt/myrelay`；若仓库在别处，修改 plist 的 `WorkingDirectory` 和 `ProgramArguments`
- 日志路径在 plist 的 `StandardOutPath` / `StandardErrorPath` 中配置
- 卸载：`launchctl unload ~/Library/LaunchAgents/com.myrelay.gateway.plist`
