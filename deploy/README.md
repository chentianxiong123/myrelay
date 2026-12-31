# 部署文档索引

每个平台一份**自包含**文档（安装、配置、构建、守护、验证、升级、备份、排障、安全），不再依赖中央部署文档。

- [手动 / 前台运行（Linux / macOS）](./manual/README.md)
- [supervisor（Linux）](./supervisor/README.md)
- [systemd（Linux）](./systemd/README.md)
- [launchd（macOS）](./launchd/README.md)
- [Windows](./windows/README.md)
- [Docker](./docker/README.md)

共同点：运行时目前是 Bun；进程名 `myrelay` 通过 `scripts/install-runner.sh` / `deploy\windows\install-runner.ps1` 创建同名二进制链接实现。
