决策台账归档 12：D52 / D74 明细（2026-12-12）

> 承接 [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)（D70–D72）。
> 主卷写入 D75 前按十进制口径检查：14,808B + D75 约 4.7KB 会破 16KB，故把最早已完结的 D52 整段迁入本卷（约 3.7KB）；写完后主卷 16,463B 仍超 16KB，再把 D74 整段迁入。
> D72 只是主卷里的指针，全文早在 `archive-11`，本卷不重复收录。结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D52 core 层清债：偏差报表聚合 / 出牌候选池（2026-12-11）

- **问题**：`deviationTracker.js` 22,092B、`playAdvisor.js` 19,409B，两个都在 `LEGACY_OVERSIZE` 豁免里。前者把「落库 / 状态机 / 报表聚合」混在一个类里，后者 325 行的 `planTurnPlay` 前 125 行全是「准备搜索输入」。D51 已把 `main.js` 移出豁免，这两个是最后的代码债（剩 `app.js` / `styles.css` 属渲染层，另案）。
- **方案**：`deviationReport.js`（5.8KB）只导出 `buildDeviationReport(records)` 等纯函数，`getReport()` 缩成一句；`planInputs.js`（7.0KB）导出 `buildPlanInputs(boardState, opts)`，把候选池构造整块搬走。
- **为什么按这条线切**：候选池「加一张牌就要改」，搜索选优「改口径才动」——两者变更频率差一个量级。混在一个函数里，每次加牌都得在 325 行里翻，且改动面覆盖到搜索逻辑，测试也跟着变脏。
- **搬家的第一原则是不改口径**：`deviationRate` 仍只算四类客观错，「留法力」仍只走 winrate 分组；`planTurnPlay` 的候选顺序（币/激活先当费用来源 → 任务牌单拎 → 费用未知跳过 → 技能追加在末尾）逐条保持原序。测试第 24 节的第 9 组专门钉这件事：`DeviationTracker.getReport()` 必须与 `buildDeviationReport(records)` 的 `JSON.stringify` **逐字节一致**。
- **验收**：`deviationTracker.js` 22,092 → **17,375B**、`playAdvisor.js` 19,409 → **14,470B**；`LEGACY_OVERSIZE` 从 3 项降到 2 项（只剩 `app.js` 45.6KB / `styles.css` 22.0KB）。
- **测试**：新增第 `24` 节（13.6KB）。报表 9 组（空样本给 null 而不是 0% / 偏差率不含留法力 / 两侧样本门槛 / topMissed 排序 / byTurn 上限 / recent 裁剪 / 脏数据 / 与 tracker 一致），候选池 9 组（币与激活 / 任务 / 未知费用 / 空位 / 技能 / 存活敌人 / 地标 / 端到端）。
- **踩到的坑**：
  - `buildDeviationReport` 主循环跳过了 falsy 记录，但 `recent` 用 `[...list].sort()` 排**原始数组**，null 照样进比较器 → `Cannot read properties of null (reading 'timestamp')`。修法是在入口统一 `.filter(Boolean)`，而不是给比较器加兜底。**同一个函数里「跳过脏数据」的逻辑只许有一处**，否则两处口径迟早分叉。
  - 两处断言本身写错了：脏数据组期望 `games === 2`（实际只有 1 条有效记录）、期望 `deviationRate === 0`（与第 1 组「无评估回合必须是 null」自相矛盾）；地标组夹具没给 `durability`，`calcDurability` 返回 0 于是全被跳过。**断言写错时先怀疑断言**——这三处都是测试的错，代码一直是对的。
- **被否**：
  - 把 `deviationReport` 做成 `DeviationTracker` 的方法集合（`this.buildReport()`）——那样仍然要 new 一个 tracker 才能测报表，边界问题原样保留。
  - 让 `planInputs` 顺手把「搜索后的选优」也包进去——那就成了换个名字的 `playAdvisor`，且会把变更频率高的部分和低的部分重新缝在一起。
  - 给 `recent` 的排序加 `(a && a.timestamp)` 兜底——治标：下一次有人写第二个 `[...list]` 又会踩同一个坑。

### D74 记牌窗「复盘最近对局」：离线复盘一键入口（2026-12-12）

- **问题**：D66–D68 做好的离线复盘只有一条入口——`npm run audit:replay`。它要求玩家开终端、记得加路径参数，对「刚打完一局想知道哪里打错」的即时需求完全不成立；而复盘本身是纯本地读盘 + 纯函数判定，零网络零模型，天生适合放在战绩页上。
- **取舍**：在战绩页顶部加一颗按钮，主进程新增 `panel:audit-replay` 通道，内部走 `core/replayAuditScan`（D74 新抽的扫描层）→ `core/replayAuditor`。**不新建窗口、不发请求、不调 Ollama**；扫描目录取当前 `watcherStatus` / `logsLocator` / `configStore.customLogsDir`，现算不缓存（玩家刚换目录就该扫新目录）。
- **为什么抽 `replayAuditScan.js`**：扫描与多文件汇总原本只长在 CLI 里。要让按钮和 CLI 数字一致，只能共用同一份实现——各写一份迟早会漂（一边按 mtime 排序、一边按 readdir 自然序，出来的「最近对局」根本不是同一批）。现在 CLI 只剩参数解析与打印，`--json` 的字段名保持不变（对外契约）。
- **按 mtime 从新到旧 + 最多 12 个文件**：入口叫「复盘最近对局」，拿到最新日志才算成立；Power.log 动辄几十 MB，全扫会让按钮点下去像卡死。CLI 也吃同一顺序（以前是 readdir 自然序，纯属偶然）。
- **三种失败态都返回结构化提示，不抛**：`no-logs`（没找到 Power.log）/ `no-turns`（日志里没有可识别回合）/ `error`（读盘异常）。`ipcHandlers` 里再包一层 try/catch，连「主进程没装配复盘模块」都收成 `unavailable`——渲染层永远拿到同一形状的对象，不会出现「点了没反应」。
- **UI 落在 `auditView.js`**（不是塞进 `statsView.js`）：只负责加载态 → 一行摘要 + Top 错题列表 + 收起/展开。摘要行照 `formatReport()` 的措辞（`复盘：N 局 / M 个我方回合 · 漏斩杀 a · 顺序可优化 b · 路线分歧 c`），无错题时给「未发现高价值复盘点，本批回合打得干净。」——与命令行逐字一致。
- **防 20KB**：`trackerPanels.js` 只加接线（点击 → `api.auditReplay()` → `audit.renderResult()`），9,416 → 10,227B；`tracker.js` 一字未动（16,110B）。样式进 `tracker-panels.css`（+1,883B，第 27 节基线登记 24,909 → 26,792）。
- **测试**：22 节通道 17 → 18 条，加四分支（空目录 / 无错题 / 有错题 / 抛错与未装配）；39 节加扫描层（mtime 排序、单文件汇总与 `scanReplayLogs` 口径一致、`no-logs` / `no-turns`、`maxFiles`、冒烟模式不碰真实目录）；新增 25b 节专测 `auditView`（加载清旧结果 / 空态提示 / 摘要与错题列表 / 收起展开不丢内容）。冒烟在战绩页点按钮，断言有中文反馈且按钮恢复可点。
- **验收**：`replay:test` 39 节全过（新增 25b）；`smoke` PASS（`Audit replay (没有找到 Power.log…)`——冒烟不碰真实机器，走的是空态分支）；`check:size` 165 文件 0 豁免。
- **被否**：
  - 直接在渲染层 require core 模块扫盘 —— 渲染进程没有 fs 权限（`contextIsolation` + CSP），也违反「渲染层不碰 IO」的分层。
  - 让按钮跑 `child_process` 调 CLI —— 多一个进程、多一份超时与编码问题，且 CLI 是给人看的，不该被 UI 复用。
  - 每次点击都重建卡表索引 —— 几十毫秒 × 每次点击，纯浪费；改成整进程懒加载一次。
  - 扫全部历史日志（不设上限）—— 「最近对局」的语义就不对，还会让按钮从「点一下」变成「等十秒」。
  - 把结果渲染塞进 `statsView.js` —— 那个文件已经在管 KPI / 分组 / 最近对局三块，再塞复盘会让它变成第二个 `tracker.js`。
