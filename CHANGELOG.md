# Changelog

本项目变更日志。日期格式 YYYY-MM-DD，按日期倒序。

## 2026-12-16

- **chore(维护)**：补 `scripts/` 运维脚本（9 个）、`docs/DEPLOYMENT.md` / `docs/DEPLOYMENT_DOCKER.md`、
  `Dockerfile` / `docker-compose.yml` / `.dockerignore`、`package.json` scripts 段；README 加部署与运维章节与目录结构。
- **fix(web)**：面板不再每 5 秒重拉 82KB 的 `/api/config`（只在首屏 / 手动 / 可见时取），轮询行为修正。
- **refactor(panel)**：统一「写 config.json 之后怎么让运行时生效」的写法（3 处 `setCfg+configureX` → `reloadRuntime`）。
- **refactor(config)**：旧 providers 转换去重、修多 provider 选择 bug、config 写入串行化（原子写 + 并发锁）。

## 2026-12-15

- **fix**：Retry-After 走上游真实值、修实例查找误改、阈值提到 config。
- **refactor(protocols)**：抽出公共 SSE 解析器，消除 8 处重复样板。
- **fix**：放宽 Bun idleTimeout、接上会话清理、清死代码与垃圾、过期文档转内部。
- **refactor**：把 `/api/*` 面板路由从 `server.ts` 拆到 `src/routes/panel.ts`。
- **refactor**：目录归并、去重、构建产物移出 git，文档与代码对齐。
- **fix(log)**：修好系统日志的清空 / 筛选按钮。
