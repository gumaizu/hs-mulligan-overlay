HANDOFF 归档 5：D62–D63 明细（2026-12-12）

> 承接 [`handoff-archive-4.md`](./handoff-archive-4.md)。D63 收尾时 `handoff-archive-4.md` 已到 17,321B，D62 明细迁入会破 18KB，按十进制口径新开本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

**本地 Firestone 抽到/发现胜率增益接入（2026-12-12，D62；从 `HANDOFF.md` §1 迁入）**

- **数据闸**：`slotAdvisor.buildDeckCardStatsIndex` 从当前卡组 `先后手留牌` 按 `抽到次数` 加权合并先/后手，`抽到次数 >= 30` 才入索引；只读中文落盘键，零请求、零读盘。`rendererState` 按卡组对象身份缓存，100ms 推送不重复归一化。
- **出牌**：`planTurnPlay` 新增可选 `cardStats`；`tacticalEngine` 两处调用透传。统计只在 `|分差| <= 0.5` 的近分决策做 `[-0.3,+0.4]` 有界 tie-break，英雄技能不吃统计，D60 末位兜底/补刀/斩杀不变。
- **标签**：`|drawnImpact| >= 2.0%` 才在步骤与 `plan.plays[].statNote` 附 `+5.7%抽到` 一类短标签；1200 预算守卫仍先丢攻略/习惯，姿态与 steps 规则不让位。
- **发现**：`discoverCoach.lookupDeckDiscoverRate` 补读 `胜率增益(%)`，≥300 次才把 `(发现57%)` 升级成 `(发现57% +2.3%)`（负号照实），60 字效果上限不变。
- 测试第 35 节：归一化/阈值、有界 tie-break、D60 闸不破、高/低增益标签、发现正负增益与小样本、1200 预算。
