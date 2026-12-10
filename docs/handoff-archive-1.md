# HANDOFF 归档 1：D17–D36 明细（2026-12-08 ~ 2026-12-11）

> `HANDOFF.md` 主文件只留「架构快照 + D37–D38 明细 + 仍在生效的红线 + 未闭环待办」；更早批次的明细原文按时间倒序收在这里，**内容未改写**。
> 决策全文见 `docs/decisions-tracker.md`（D32–D38）与 `decisions-tracker-archive.md`（D1–D23）、`decisions-tracker-archive-2.md`（D24–D31）。

## 英雄技能降权 + 出牌步骤竖排（2026-12-11，D36）

- **算分**（`playAdvisor`）：英雄技能基础分 1.6 → **0.6**（同费手牌最低 1.5，严格低于手牌）；只有**能补刀**（技能伤害 ≥ 残血随从）或**对手 ≤12 血抢血期**才加分，其余靠 `curMana*3` 的费用项在没牌可打时填剩余法力。Prompt 同步加「非补刀或空过不要硬点英雄技能」。
- **竖排**：`trackerCoach.renderOrder()` 按 `→` / `->` 拆成 `1. 冰川裂片` 式竖排（序号 `#94a3b8`、牌名 13px/700 亮白、行距 1.28）；**协议不变**，只在渲染层拆。`MAX_ORDER_CHARS` 22 → **36**，`fitOrderText()` 改为**始终压缩**（剥「打出」/身材/费用括号、英雄技能归一）；`syncHeight()` 读 `offsetHeight` 自动变高。
- **测试**：`18b` 三条（同费优质手牌不点技能 / 残血抢血技能入选 / 空手填费）；smoke 断言 `.coach-order-step` 恰好 2 行。

## AI 教练默认模型升级 7B（2026-12-11，D35）

- **默认**：`configStore.aiCoachModel` = `qwen2.5:7b`，`aiCoach.DEFAULT_OLLAMA_MODEL` 同步；`aiCoachModelUpgraded7b` 标记做**一次性迁移**（旧默认 3b → 7b，手改回 3b 后不会被再次覆盖）。设置抽屉仍可手改。
- **实测（3060 Laptop 6G，炉石未开）**：`ollama ps` 5.0GB、`16%/84% CPU/GPU`；冷加载 8.85s；**盘面变化**的热延迟 median 1049 / max 1494ms（同一 Prompt 重复测会命中 prompt cache 只有 1.3s，别拿那个数当结论）；发现三选一 max 907ms。
- **风险**：5.0GB 吃掉 6G 大半，开炉石后更多层被挤到 CPU，实战延迟会高于实测；觉得卡就在设置里改回 `qwen2.5:3b`。

## AI 教练语气拟人化（2026-12-11，D34）

- **人设**：`coachContext.COACH_PERSONA`（坐在旁边看牌的炉石老哥、说大白话、用炉石黑话）+ `BANNED_TONE_PHRASES`（有效解决/减少敌方威胁/同时留有后续/合理利用/提升胜率）写进两个 Prompt，**共用一处常量**；各带 2 句范例（出牌：先把嘲讽过掉再铺 / 别解了直接抢脸；发现：拿火球留着偷鸡 / 拿寒冰箭保命）。
- **温度**：`ollamaClient` 0.15 → **0.35**（JSON Schema 锁结构，抬温只改措辞）。
- **顺带修**：`order` 超长先 `compactOrderStep`（剥「打出」/身材 `4/3`/费用括号、英雄技能归一）再 `fitOrderText` 按 `→` 边界收；模型把模板占位符当 `reason` 返回时 `isPlaceholderReason()` 判空；发现 Prompt 改 `clipText` 保留换行（原来被压成一行）。

## AI 教练回合内「新牌入脑」重算（2026-12-11，D33）

- **判定（纯 Node）**：`aiCoach.detectNewHandCards()` / `hasNewKnownHandCard()` 比对两帧 `me.hand`，只有「新 `entityId`」或「未知（无 `cardId`）→ 已知」算增量；打牌只减不增，不命中。
- **控制器**：换回合第一帧只建基线（该帧归 600ms 回合初触发）；之后新牌入脑 **500ms 合并防抖** → `_execute({ silent: true })`：不推 `loading`，保留上一条建议直到新结果回来，出结果照常触发 420ms flash。`!this._debounceTimer` 保证回合初窗口内的抽牌不重复排队。
- **门槛与开关**：`mana.avail > 0` 或新牌是**已知 0 费**牌才重算；`aiCoachEnabled && aiCoachAutoTrigger` 任一关闭即不生效；盘面指纹照旧去重（同手牌组合命中缓存不重发）。
- **优先级**：斩杀 `shouldSkipAiCoach` 先短路（红卡、不调 Ollama）；发现弹窗期间 `onDiscoverStart` 清掉待发重算并冻结基线，选完 `onDiscoverEnd` 后新牌进手自然触发一次。

## 更早的 AI 教练批次（D29–D32）

- **链路**：`lethalSolver` 判斩杀 → `shouldSkipAiCoach()` 一票否决绝不调 Ollama → 非斩杀我方回合把 `playAdvisor.alternatives` 做成 A/B 选择题；发现/抉择另走 `discoverCoach`（`GENERAL` 2~4 选 1），触发瞬间 `abort()` 在途普通请求。
- **模块**：`aiCoach`（守门/指纹/Prompt/解析）+ `coachContext`（人设、攻守定位、AOE 预警、防复读）+ `discoverCoach`；`ollamaClient`（`format` JSON Schema + `keep_alive:"10m"`）+ `coachController`（600/500/120ms 三档防抖）。
- **防胡说**：`sanitizeCoachOrder()` 三道判废（数字链 `1-3-2-4` / 去数字标点后中文 <2 字 / 既无牌名也无动作词）→ 一律回退对应 `pick` 的本地 `alternatives` 中文步骤，模型原文不展示；兜底自带 `MAX_ORDER_CHARS` 上限，不会被二次切成半截 `…`；`reason` 22 字由 `trimNatural()` 在标点收口。
- **UI**：`#trackerCoachCard` 在右侧己方记牌窗顶部（斩杀红卡置顶 / 发现亮青 `#38bdf8` / 普通琥珀 + 420ms flash / offline 灰标）；`#tacticalStepsBox` 顶部一行 `.tactical-context`。

## 已收口批次（D17–D28 + 体积债）

- **贴牌条**（D24–D25）：第四个窗口 `slotStrip`（`AGENTS.md:10` 一次性特批），`focusable:false` + 鼠标穿透常开；槽位比例按 1920×1080 截图量出（`choiceSlots.js` 里的常量**勿凭感觉改**）；窗口矩形 = 首尾卡外沿，底边 = 卡顶上方 `CARD_GAP(6)+FRAME_OVERHANG(20)` DIP、上限 80，**主进程定高度、渲染层 `bottom:0` 对齐**；拿不到炉石窗口矩形 → 主屏 bounds + `config.slotStripOffset{dx,dy}`；发现要 `GENERAL` + `CountMin=1 CountMax=1` + 正好 3 个带 `cardId`。
- **可读性 / 发现胜率**（D26–D28）：字号 17/13px + 胶囊底框；`MAX_STRIP_HEIGHT` 保持 80（瓶颈是「横幅下沿到卡顶」，1080p 71 DIP / 125% 51 / 150% 38），`< COMPACT_STRIP_HEIGHT(48)` 下发 `compact`；条显示起手时隐藏并清空 `#mulliganGrid`（判据是「条真的在显示」）；发现胜率只查本卡组，`≥100` 出胜率、`≥300` 出增益、`30~99` 小样本、`<30` 灰字 `无统计`（跨职业「6 张全空」是 top-80 截断，别再当 bug 查）。
- **回溯**：`RESET_GAME` 复用实体 ID，靠 `FULL_ENTITY - Updating` 覆写，`tracked.cardId` 优先于行内 `cardId`，否则旧牌名/旧 ID 会灌进选牌。
- **口径**：`cardRowBuilder` 的 `playedCards`（已出）与 `revealedCards`（已露面）**别合并**；奥秘候选 = 原型构筑 > 职业池，触发过剔除，费用对不上放宽不清空，`applySecretCandidates` 必须在 `predictOpponent` 之后。

## 历史批次索引（A–N）

A–K（2026-12-08~09：数据源验证 / 留手门槛 / AOE 生成器 / `finalBoard` / 对位降级 / 三态 / 奥秘 / `logLocator` / 夹具拆分）见 `git log` 与 `decisions-tracker-archive.md`。

| 批次 | 一句话 | 决策 |
|---|---|---|
| L | 贴牌条：起手/发现贴到卡牌正上方（含从零补发现解析）+ 真机三修（`GENERAL` 枚举、非 GameState 行定稿、先手 3 张 + `FRAME_OVERHANG`） | D24–D25 |
| M | 体积债：`powerParser` / `trackerEngine` 拆 7 个模块（原型装配 + 664 帧等价自证），摘除豁免 | — |
| N | 可读性 17/13px + 胶囊 + `compact`；面板去重；发现牌胜率 + `CORE_` 归一化 + `无统计` | D26–D28 |

## 日志解析坑点补充（从 HANDOFF §3 迁出，仍在生效）

- **「拼装」机制（D38 探明，暂未落库）**：`BE_044`（F3TCH3R 寻回机）走 `ChoiceType=GENERAL CountMin=1 CountMax=1` 选组件（`Source=[... id=162]`，`SendChoices m_chosenEntities[0]=[暮光神锤 id=169]`）；产物随从身上依次出现 `tag=4973 value=<组件实体ID>`、`tag=ASSEMBLED_MINION value=1`、`tag=CRAFTABLE_SECOND_HALF_DBID value=...`、`tag=HAS_ACTIVATE_POWER value=1`、`tag=3085 value=3`（疑似激活消耗），随后 `tag=ZONE value=HAND`。要接这个机制就从 **`4973` + `ASSEMBLED_MINION`** 起手，别只认卡名。

- **`dbf-map` 的 `isDamage` 不能判 AOE**：火球术、寒冰箭、炎爆术同样为真，只有卡牌文本能分单体/群体——「随机对一个」是单体，「使你的所有随从变形」是自增益。**迷乱（攻防互换）按设计不进表**。
- **AOE 文本五类措辞缺一类就漏一批**：`对所有…`、`消灭…所有…随从`、`随机分配到所有…`、`随机对两个…`、`将所有随从移回/变形`、`使每个随从随机攻击`；改规则后跑 `--review` 逐条核对。
- **生成物依赖兄弟仓库 `.preview/cards.latest.json`**（临时目录，可能被清理）：生成物已提交、运行时零依赖；重生成前先确认源文件在。
- 召唤失调是硬前置：当回合打出、无冲锋/突袭的随从不能攻击，`eligibleAttackers=0` 时豁免一切攻击类判定。`availableMana` 是「剩余法力」不是「总法力」；`dbf_map.cache` 的 `cost` 不可信（多张显示 0）。日志 `tag=DEATHRATTLE` 不可靠；`CS2_017o` 是附魔不是随从；`missed` / `off_plan` 只作参考，不计偏差。

## 验收口径（待观测，从 HANDOFF §2 迁出）

- **偏差模型 v3 的验收标准**：「攒 5~10 局看留手胜率」不可证伪（1/3 留手密度下 10 局只有 3 个留手局）。新标准：**累计 ≥20 局后偏差率仍为 0 → 判据过窄，扩类**（候选：该解没解 / 该铺没铺）。**C 档（威胁提示）押后**，等样本有结论再评估。
- **`boardRefresh` 被动观测**：`deviation-log.jsonl` 每条该字段 `null` = 不是在自己回合结束，`{used,manaFrom,manaTo,changed}` = 用了最终盘面。攒几局看 `changed: true` 出现几次，**别为验它专门凑局面**。5 秒本地数据轮询 + 状态栏「本地 xx-xx」同样未真机验证。
