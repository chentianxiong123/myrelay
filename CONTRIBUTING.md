# 贡献指南

感谢参与 myrelay。规则很短：

## 提交

- **commit 用 Conventional Commits**：`fix:` / `feat:` / `refactor:` / `docs:` / `chore:` / `test:`。
- **不提交 `config.json`**（含密钥，gitignored）；密钥 / 出口只在各自本机。
- 每次提交**只做一件事**，方便回溯与 `git bisect`。

## 提交前自检

```bash
bun run typecheck     # 后端类型检查
bun run test          # 238 个用例
```

- 改 `web/` 前：`cd web && bun run build`。
- 新增运行时依赖时同步 `bun.lock`。

## 代码约定

- 后端：`src/` 按职责分文件（见 README 目录结构），新 provider 只实现 `src/provider.ts` 的接口。
- 前端：React + Vite，页面在 `web/src/pages/`。
- 文档：改行为要同步 `docs/` 对应说明；**时效性断言一律以代码为准**。

## 分支

- 直接改 `main` 也行（自用项目），但 commit message 必须规范。
- 需要实验：建分支 `feat/<name>`，合并回来再删。

## 上游安全

免费额度有风控；**不要**在测试里打真实上游（用 `tools/mock-proxy-chain/` 模拟）。
