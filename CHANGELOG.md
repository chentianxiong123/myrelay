# Changelog

本项目变更日志。日期格式 YYYY-MM-DD，按日期倒序。

## 2026-12-29

- **feat(scheduler)**：每日任务调度器不再每 60 秒空转 —— 改成**按下一个到点时间 `setTimeout`**（无启用任务时零定时器）；跳过没有启用实例的模板；配置热重载/开关模板自动重算下次唤醒；`status()` 暴露 `nextRunAt`。全局 `dailyTest.enabled` 作为总开关（默认关，模板不能越过总开关单独打开）。
- **feat(sticky)**：sticky 落盘改为可配置且**默认关闭**（`sticky.persist=false` = 只留内存：不读/不写 `logs/sticky.json`、不起 30 秒落盘定时器、退出也不写盘）；开启时恢复原逻辑（热重载切换开关即时生效，并可把磁盘上未过期 pin 并回内存）。
- **feat(panel)**：设置页新增「定时与持久化」区：sticky 落盘开关 + 每日任务总开关/时间/并发，`POST /api/settings/runtime`。
- **test**：新增每日任务总开关/无启用实例 nextRunAt=null/下次唤醒时间、sticky 落盘门控测试（合计 503 通过）。

## 2026-12-28

- **feat(proxy)**：把「代理池」拆成两层：**出口（exit，1:1 连接串）** 与 **代理池（pool，一批出口 + 内部测试）**。
  旧 `proxyPools` 单值条目加载时自动迁移为同名出口，实例 `proxyPool` 指向出口名时兼容解析；配置落盘迁到新结构
  （`exits` + 新 `proxyPools: { exits: [], strategy, retryAttempts }`）。
- **feat(pool)**：池绑定实例选路：过滤「出口启停 + 出口连通冷却 + 实例×出口额度冷却」→ 按策略（random/round-robin）选出口；
  传输层失败只记**出口连通性**并同请求换出口重试（不冷却实例）；上游 HTTP 错误按 `cooldownRules` 落到
  **`(实例, 出口)` 复合冷却**（ban 规则仍升级实例永久隔离）；全池筛空返回 503 `pool_exhausted`，不污染实例 health。
- **feat(pool)**：池内部测试（SSE）：`/api/proxy-pool/test-connectivity` 连通性筛；
  `/api/proxy-pool/test-instance` 用绑定实例身份对池内每个出口跑真实测试，筛掉额度耗尽的出口。
  新增出口 CRUD / 批量导入 / 池注入端点（`/api/exits`、`/api/exit/*`、`/api/proxy-pool/inject`）；
  mihomo 同步改为 listeners → 出口（可 `pool` 参数顺手注入池）。
- **feat(state)**：`state.json` v2 保存 `exitHealth` / `pairHealth`（兼容读 v1）。
- **feat(panel)**：左侧导航「代理池」→「代理」，页面分「出口列表」「代理池」两个 Tab；
  实例绑定下拉区分出口（1:1）与代理池（多出口）；模型探测支持按出口/池解析。
- **fix(test)**：一键测试 / 每日任务的失败归因同步下沉到池：绑池实例按结果里的出口名记 `(实例,出口)` 或出口连通冷却，不再误冷却整个实例；绑单出口实例仍按实例级冷却。
- **docs**：新增 `docs/代理出口与代理池设计.md`。
- **test**：`test/proxy-pool.test.ts`（10 条）+ `test/proxy-pool-edge.test.ts`（31 条：出口类型推断/旧格式混存、round-robin/random/排除/停用/冷却到期、退避封顶、模板 quota 覆盖、minFails、快照恢复与过期、retryAttempts=0/用尽、500 不重试、ban 升级、forceExit、silent 不写健康、全停用 503、单出口失败归因、旧 proxyPool→出口、ECH、embed 走池、applyTestOutcomes 池/实例/直连三分支、egressProxyForInstance）。

## 2026-12-27

- **feat(state)**：运行态持久化到 `state.json`（冷却 / 失败数 / 隔离 / 每日任务上次运行时间）。
  以前这些只在内存里：**进程重启或一次 config 热重载就会重建 Router，所有冷却瞬间失效** ——
  「429 已冻结 24 小时」重启后立刻复活，坏实例又被真实请求打。现在：
  `Gateway.snapshot()/restore()` + `onChange` 回调（debounce 500ms 原子写，退出前同步写）；
  `reloadRuntime` 把旧网关的 health 带进新 Router；每日任务的 `lastRunAt` 也一起存，
  重启后不会重复跑当天的任务。文件损坏只打 stderr，不拦启动。
- **test**：`test/state-store.test.ts`（12 条：过期丢弃、隔离保留、round-trip、坏文件、
  合并、快照/恢复等价重启、onChange 只在真变化时触发、每日任务 seed）。

- **feat(panel)**：一键测试示例的失败结果**接入现有失败冷却机制**（`gateway.fail()` → `config.cooldownRules`），
  面板加「不过就记冷却」开关（默认开）。以前测试是 silent 的，测出 429 对运行态毫无影响 ——
  实例照样留在池子里被真实请求继续打；仓库里那条「opencodezen 429 冻结24小时」规则因此一直对测试不生效。
  现在时长/策略全由规则决定，不新增任何状态。
- **feat(panel)**：新增 `POST /api/instance/cooldown { results: [{ id, status, error }] }`：把一批失败结果
  喂给冷却引擎（不写配置、不记统计），返回每个实例算出的 `cooldownLeftMs` / `banned`。
- **revert**：回退上一版自造的 `InstanceConfig.cooldownUntil`「冻结」机制（含 `/api/instance/cooldown` 的
  hours 参数、实例菜单冻结项）。那套东西和现有冷却机制并行，属于重复造轮子。
- **test**：`test/instance-cooldown.test.ts`（5 条：429 命中 24h 规则、502 未命中走默认、ok() 清零、
  规则 templates 作用域、空输入）。
- **feat(panel)**：新增**每日任务**（按模板每天测一次 → 自动排除坏实例）。`dailyTest` 全局默认 +
  `templates.<name>.dailyTest` 覆盖（enabled / hour / minute / concurrency / prompt），到点复用一键测试
  的同一条执行路径，失败仍走 `gateway.fail` → 冷却规则链。一天只跑一次，启动时不补跑（避免重启风暴），
  调度参数每 tick 现读配置。面板模板详情加「每日任务」按钮（启用/时间/立即跑一次/上次结果）。
  新端点：`GET /api/daily-test`、`POST /api/template/daily-test`、`POST /api/daily-test/run`。
- **refactor**：把 `runChatTest` / `pickTestModel` / `runWithConcurrency` / `applyTestOutcomes` 从
  `routes/panel.ts` 抽到 `src/test-run.ts` —— 一键测试和每日任务必须走同一份逻辑，否则两边判定会漂移。
- **test**：`test/daily-test.test.ts`（13 条：调度时间/时区、模板覆盖、只测启用实例、结果进冷却、
  一天一次、启动不补跑、enabled=false 不跑、runNow 无视时间）。

## 2026-12-26

- **fix(log)**：日志系统审计（当前生产 `logLevel=debug`）修掉的真 bug：
  - **`logPath` 启动即丢**：以前只有面板保存那一刻调 `setLogPath`，`AppConfig` 里根本没有这个字段，
    重启就回到默认 `logs/`；而且绝对路径被 `join(projectRoot(), p)` 拼成 `<项目根>/var/log/...`。
    现在 `logPath` 进配置，启动与热重载都应用，绝对路径原样使用。
  - **`system.log` 从不轮转**：只有 `requests.log` 有 5MB 轮转逻辑，系统日志无上限增长。
    抽出 `rotateIfNeeded()` 两个文件共用（都保留一份 `.1`）。
  - **`session_missing` 计数是假的**：日志写「30 秒内 N 次」，但 `sessionlessCount` 从不清零（实际是
    「自启动以来」）；且每 30 秒一条 warn，warn 档下每天几千行噪音。改成 info、5 分钟一条、报完清零。
  - **`freepi_warm_failed` 无节流**：一个坏出口能刷出上百条同文警告（实测 105 条）。改成每实例 60 秒一条，
    期间被压掉的次数在下次报告里带上。
  - **`logs/errors.log` 是幽灵**：注释/文档写着「非 200 落 errors.log」，代码从没实现；
    `/api/logs?file=errors` 还静默回退成请求日志（面板标签与内容对不上）。删掉说法，未知 file 直接 400。
  - **日期筛选按 UTC 解释**：面板传 `YYYY-MM-DD` 被拼成 `T00:00:00.000Z`，非 UTC 机器上选「今天」
    会漏掉当天前几小时。改成按本机时区解析。
  - **行数上限前后端不一致**：前端允许 5000，后端 clamp 2000（超了静默变少）。统一 5000。
  - **测试污染生产日志**：`test/monitor.test.ts` 的「能写进去」用例直接写真实 `logs/system.log`，
    在生产机跑一次测试就留下一条 `[ERROR] probe_ok`（面板上看像真出过故障）。改用临时目录，
    并顺手覆盖「绝对路径」回归。
- **feat(web, logs)**：日志查看器加**等级过滤**（只过滤显示，不改落盘等级）；设置里显示生效的绝对目录；
  `debug` 等级加「会落盘用户消息正文」的提醒。
- **feat(log)**：`requests.log` 新增 `path=` 字段（`/v1/chat/completions` / `/v1/messages` /
  `/v1/responses` / `/v1/embeddings` / `/internal/chat/completions`）。一个中转同时说三套协议，
  以前日志里分不清一条 200 是哪个端点打来的。旧调用方不传就不写这个字段。
- **ops**：生产 `logLevel` 从 `debug` 降回 `info` —— debug 会把用户消息正文落盘。

- **feat(panel)**：供应商页 / 搜索供应商页的模板详情页加「整体启停」开关（复用 `POST /api/provider/toggle`，
  启停该模板下全部实例、写 `config.json` 后热生效）。搜索供应商同样适用，之前只有设置页一个入口。
  README 与 `docs/search-providers.md` 补上这块说明（此前功能存在但零文档）。
- **fix(web, proxies)**：单个池「测试连接」的延迟一直显示不出来（后端返回 `latencyMs`，前端读的是 `elapsedMs`，
  `api.ts` 的类型声明也跟着错）。顺带显示真实出口 IP。
- **feat(web, proxies)**：一键测速后自动按延迟排序（可达的升序在前）+ 标记「最快」池，结果消息里直接报最快池与延迟。
- **fix(web, ModelManager)**：「本机直连（IPv4 / IPv6 / 自动）」三个选项此前**完全等价**——出口解析对 `local:*`
  一律返回 `undefined`，IP 族根本没往下传。现在 `ipFamily` 透传到 `/api/models/probe` → `fetchVia` 直连钉扎；
  直连分支也不再绕过 `fetchVia` 走裸 `fetch`。
- **fix(web, ModelManager)**：探测上游后不再自动勾选全部模型（原来点一次「探测」等于把上游所有模型默默塞进
  模板清单，保存时才一次性加几百个）。改为提示「新增 N / 模板已有 M」，要全加用「全选上游」。
- **feat(probe)**：`probeUpstream` 返回 `elapsedMs`；「一键测试」在实例行显示耗时，消息里报最快实例。
- **feat(web, ModelManager)**：模型测试支持「连测 3 次」，显示最快 / 平均延迟。
- **feat(panel)**：批量测试 / 测速全部改成 **SSE 流式**逐条返回（`/api/models/probe-all`、`/api/models/test-all`、
  `/api/search/test-all`、`/api/proxy-pool/test-all` 均支持 `stream:true`），前端边测边显示、带 `3/12` 进度、可「停止」。
  之前是一次性 `json()` 返回：27 个池 / 30 个实例要跑几十秒，界面只有一个「测速中…」，看着像卡死。
- **feat(panel)**：新增「一键测试示例」：供应商页对模板下每个启用实例**真跑一次对话**
  （`/api/models/test-all`，走真实链路但 silent，不记统计/不触发冷却），行内显示 `测试 ✓ 1.2s` 与回复摘要；
  搜索供应商页对每个启用实例**真搜一次**（`/api/search/test-all`，query=myrelay），显示命中数 + 耗时。
  之前只有「探测 /models」——只能证明列表接口通，不能证明模型真能用。
- **test**：新增 `test/panel-stream.test.ts`（SSE 协议、并发限流、模型选取）。
- **fix(monitor)**：`setSilentRecord` 的全局布尔改成 `runSilent` 异步作用域（AsyncLocalStorage）。
  批量测试是并发的，全局开关会被先结束的那条测试提前关掉 —— 剩下的测试反而把 4xx 记进监控，
  同时测试进行中的真实用户请求会被吞掉。现在两边都不会错。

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
