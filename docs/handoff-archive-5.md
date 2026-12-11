HANDOFF 归档 5：D62–D64 明细（2026-12-12）

> 承接 [`handoff-archive-4.md`](./handoff-archive-4.md)。D63 收尾时 `handoff-archive-4.md` 已到 17,321B，D62 明细迁入会破 18KB，按十进制口径新开本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

**本地 Firestone 抽到/发现胜率增益接入（2026-12-12，D62；从 `HANDOFF.md` §1 迁入）**

- **数据闸**：`slotAdvisor.buildDeckCardStatsIndex` 从当前卡组 `先后手留牌` 按 `抽到次数` 加权合并先/后手，`抽到次数 >= 30` 才入索引；只读中文落盘键，零请求、零读盘。`rendererState` 按卡组对象身份缓存，100ms 推送不重复归一化。
- **出牌**：`planTurnPlay` 新增可选 `cardStats`；`tacticalEngine` 两处调用透传。统计只在 `|分差| <= 0.5` 的近分决策做 `[-0.3,+0.4]` 有界 tie-break，英雄技能不吃统计，D60 末位兜底/补刀/斩杀不变。
- **标签**：`|drawnImpact| >= 2.0%` 才在步骤与 `plan.plays[].statNote` 附 `+5.7%抽到` 一类短标签；1200 预算守卫仍先丢攻略/习惯，姿态与 steps 规则不让位。
- **发现**：`discoverCoach.lookupDeckDiscoverRate` 补读 `胜率增益(%)`，≥300 次才把 `(发现57%)` 升级成 `(发现57% +2.3%)`（负号照实），60 字效果上限不变。
- 测试第 35 节：归一化/阈值、有界 tie-break、D60 闸不破、高/低增益标签、发现正负增益与小样本、1200 预算。

**纯本地必杀线 + 最优随从交换（2026-12-12，D63）**

- **斩杀真值**：`combatSolver.detectLethal` 优先吃 `boardSnapshot.tactical`；缺时还原 raw board 交 `tacticalEngine.evaluateBoard`（复用 lethalSolver 表/法强/技能/过墙）。summary ≤45 字，差 1 血判否。
- **交换硬算**：`suggestBestTrades` 只推白吃、残血换高威胁/嘲讽、活着破盾；白送不出，≤2 条/55 字，斩杀时不出。
- **Prompt**：姿态行后注入 `【必杀线】` 或 `【推荐交换】`；1200 超线先丢攻略/习惯再让战斗行，姿态与 steps 永不丢。
- 测试第 36 节：无墙/过墙斩杀、差 1 血不误报、白吃/小换大/破盾、白送拒绝、双 Prompt 与预算梯度。

### D64 出牌顺序铁律明细（从 `HANDOFF.md` §1 迁入）

**出牌顺序铁律（2026-12-12，D64）**

- `sortPlayActions` 单点扩档：抽牌技能前置 → 过牌/发现前置（`handCount<10`）→ 法强/减费先于伤害法术 → 普通技能末位 → 同档费用升序；满手（`>=10`）取消过牌前置先腾位。handCount 经 `formatAltOption` 透传。
- 标记只用白名单 + 现成 tag（**不写泛正则**）：过牌/发现认四个确定中文名，法强复用 `lethalActions.SPELL_POWER_BY_NAME` + `spellPower>0`，减费只放符文秘银杖。不动攻击侧；任务进度/克苏恩身材无 tag 排除。测试第 37 节。
