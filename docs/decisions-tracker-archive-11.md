决策台账归档 11：D70–D71 明细（2026-12-12）

> 承接 [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)（D63–D69，16,932B）。
> 该卷余量不足 1.1KB，D70 + D71 全文（合计约 5.3KB）迁入会破 18KB，按十进制口径新开本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D70 功能瘦身：移除正向习惯记忆（2026-12-12）

- **问题**：D55/D69 留下的 `habitMemory.js`（`HabitMemory` / `HabitObserver` / `buildHabitAnchor`）用「累计 ≥2 次才说一句」的方式给建议，实际与 `playbooks.json` 的卡组核心赢法高度重叠；同时 `【习惯】` 占用 1200 字预算的一个让位档位，收益低、维护面大（落盘、观察器、事件订阅、Prompt 注入四处都要跟着改）。
- **删除**：`src/core/habitMemory.js` 整文件；`main.js` 不再 require / 初始化 / 持有 `habitMemory` 与 `habitObserver`；`parserEvents` 不再订阅 `card:played`（该事件唯一消费者是习惯观察器），`discover:start` 只同步贴牌条，`game:end` / `game:create` 不再结算或重置习惯；`trackerPush` 不再喂观察器、不再传 `habitAnchor`；`aiCoach` 删除 `habitAnchor` 入参、`【习惯】` 注入与预算让位档位，保留攻略 → 推演 → 战斗线的原顺序。
- **持久化**：不再读写 `habit-memory.json`；用户旧文件留在原处不主动删除，应用不再加载。
- **测试收口**：删除第 28 节与 `index.js` 入口；21 节事件覆盖从 10 降到 9，去掉习惯桩与异常断言；23 节去掉习惯观察器与「三端同源」，保留教练/横幅同源；30 / 35 / 36 / 38 节去掉 `habitAnchor` 与 `【习惯】` 断言，保留 1200 预算与攻略让位测试。
- **验收**：`replay:test` 1~39 中 38 节全过（无 28 节，结尾 `reg.exe` 为已知噪声）；`smoke` PASS，`hotkey=registered`；`check:size` 163 文件全 ≤20,000B、豁免 0。已自动滚动归档 D68 至 `decisions-tracker-archive-10.md`。
- **被否**：
  - 保留 `HabitObserver` 只当「正反馈」不进 Prompt —— 仍要维护观察器、事件与落盘，且与攻略卡重叠的问题没解决。
  - 把习惯文案并进 `playbooks.json` —— 攻略是卡组级静态知识，习惯是玩家级统计，两者生命周期不同，合并会让攻略文件变成动态账本。
  - 保留 `【习惯】` 但排到预算最后 —— 预算档位本身就是维护成本，且实测固定规则已接近 1200，留档只会增加截断分支。

### D71 功能瘦身：移除主窗独立战术横幅 UI（2026-12-12）

- **问题**：主悬浮窗的战术横幅（`tacticalView.js` + `#tacticalBar` / `#tacticalStepsBox` / `#miniTacticalBadge`）与玩家记牌窗的教练卡（`trackerCoach.js` 的 `#trackerCoachCard`）展示的是同一份 `tactical`：必斩红条、斩杀步骤、本地出牌建议、爆牌提示两边各画一遍。主窗那份还要自己维护折叠态（`tacticalStepsOpen`）、迷你徽标、AI 教练按钮与 175px 截断，是纯重复的渲染面。
- **取舍**：删 `src/renderer/tacticalView.js`；`index.html` 去掉迷你徽标、整条横幅与步骤抽屉、脚本引用；`domRefs.IDS` 去掉 `miniTacticalBadge` 与 8 个 `tactical*` / `aiCoachBtn` id；`app.js` 去掉 `createTacticalView` 装配、`renderTactical` / `setCoach` 调用与三处点击绑定；`styles-panels.css`（-3,121B）与 `coach-theme.css` 删掉全部 `.tactical-*` / `.mini-tactical-pill` 规则。
- **推送侧只砍主窗**：`trackerPush.flushTrackerPush()` 不再 `windowManager.send("overlay:tactical", …)`，只留 `sendTracker("tracker:state", …)` + `sendTrackerSide("player", "overlay:tactical", …)`；`buildRendererState()` 去掉 `tactical` 字段。**记牌窗与 AI 教练卡的供给一点没动**：`buildTrackerState()` 仍带 `tactical`，`withPosture()` 仍只算一次姿态，`aiCoach` 仍吃 `tactical` 出 Prompt。
- **核心零改动**：`tacticalPosture.js` / `tacticalEngine.js` / `combatSolver.js` / `turnSimulator.js` 一字未改，继续为 `aiCoach` 与离线 `replayAuditor` 供能。零新增窗口、零额外网络请求。
- **测试收口**：第 25 节删掉 `tacticalView` require、`names` 项与整段 `testTacticalView()`（6 组），标题与 PASS 行改为「格式化 / 节点表 / 起手卡」；第 23 节 `out.tactical` 断言改为「主窗投影不再带战术态」，flush 用例改为 `sendTracker` / `sendTrackerSide` 各 1 次且主窗 `send` 为 **0**；第 27 节 `.tactical-bar` 归属断言换成 `.recent-match-row`，`BASELINE_BYTES` 21,024 → 17,903。smoke 的 `stepsB` / `stepsC` 删掉徽标点击与横幅 DOM 断言，改为**反向守卫**（主窗不该再有这 5 个 id），出牌建议与必斩/爆牌改由玩家记牌窗教练卡断言，PASS 行同步。
- **验收**：`replay:test` 1~39 中 38 节全过（无 28 节，结尾 `reg.exe` 为已知噪声）；`smoke` PASS，`hotkey=registered`；`check:size` 162 文件全 ≤20,000B、豁免 0。已自动滚动归档 D69 至 `decisions-tracker-archive-10.md`。
- **被否**：
  - 保留横幅、只把 AI 教练卡砍掉 —— 教练卡是唯一带模型输出（steps / 理由 / 刷新）的展示，砍它等于砍功能；横幅才是纯重复。
  - 让横幅改成「只在主窗收起时显示」—— 仍要维护折叠态与双份 DOM，且玩家默认看的是记牌窗，收益为零。
  - 顺手删 `withPosture` / `tactical.posture` —— 姿态是 Prompt 的输入（`aiCoach` 自己也会算一份），删掉会动到教练口径，超出本批次范围。
