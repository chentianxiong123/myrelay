# 多平台部署脚本

所有平台共用同一个服务目录结构（默认 `/opt/myrelay` 或仓库目录）和进程入口
`myrelay run src/index.ts`。

- [supervisor（Linux）](./supervisor/README.md)
- [systemd（Linux）](./systemd/README.md)
- [launchd（macOS）](./launchd/README.md)
- [Windows](./windows/README.md)
- [Docker](./docker/README.md)

进程名让 Bun 显示为 `myrelay`：先运行 `./scripts/install-runner.sh`（Linux/macOS）
或 `deploy\windows\install-runner.ps1`（Windows）。

完整说明见 [docs/DEPLOYMENT_SERVICES.md](../docs/DEPLOYMENT_SERVICES.md)。
