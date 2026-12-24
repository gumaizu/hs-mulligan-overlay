# 项目交接与开发铁律 (AGENTS.md)

> 未获用户明确同意，严禁擅自修改本文件；全局红线、沟通方式、删除三步法等见全局说明。

## 1. 项目定位
- `hs-mulligan-overlay`：Windows PC 端炉石传说本地悬浮窗（Electron + 纯 JS），默认基于本地日志运行、零外挂点击；仅在显式开启云端推荐/评估（如 `free_plan`、`eval:cloud`）时发起网络请求。
- 严禁改动兄弟仓库 `hearthstone-firestone-scraper`。

## 2. 架构边界（目录说明见 README.md，视觉规范见 DESIGN.md）
- 模块索引见 [`HANDOFF.md` §0](./HANDOFF.md)，架构速查见 [`ARCHITECTURE.md`](./ARCHITECTURE.md)，决策与阈值台账见 [`docs/decisions-tracker.md`](./docs/decisions-tracker.md)。
- `src/core/`：纯 Node/JS 业务逻辑，**严禁引入任何 Electron 依赖**。
- `src/main/`：Electron 主进程、窗口管理、100ms 节流 IPC。
- `src/renderer/`：顶部悬浮窗 + 左右双侧记牌窗，**禁止随意新增独立窗口**。

## 3. 开发与验收红线
- **先设计后编码**：改动涉及 2 个以上文件时，先输出简短方案与改动清单，确认后再写代码。
- **复用优先与单点规矩**：写新函数、新规则前，先搜项目里有没有现成实现；同一条业务规矩只保留一处。
- **文件大小拦截**：提交被 `.git/hooks/pre-commit`（`scripts/check-file-size.mjs`）拒绝时，按报错把文件按功能拆分后再提交。
- **必须跑通双测试**：每次代码改动完成后跑通 `npm run replay:test` 与 `npm run smoke`（自动 `app.exit(0)` 退出；若终端存在 `ELECTRON_RUN_AS_NODE=1`，先清除后再跑 `smoke`）。
- **新功能/修 Bug 必补测试**：把脱敏用例补进 `scripts/replay/sections/` 对应分节（入口 `scripts/replay/index.js`，`npm run replay:test` 仍是一句话）；测试必须用临时目录，不得污染真实 `match-history.json`、`deviation-log.jsonl` 或炉石 `log.config`。
- **视觉验收交用户**：Agent 只负责日志、回放测试与量化指标验收；浮窗位置、字体、单行提示条与遮挡效果一律由用户实机拍板。
- **协作与同步**：`Hermes` 仅做记忆管理、轻量问答与定时流程，不写代码。显著变更提交后同步推送至 `origin` 与 `local`（`D:/backups/hs-mulligan-overlay.git`）。
