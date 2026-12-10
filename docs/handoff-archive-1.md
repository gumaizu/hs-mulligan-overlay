# HANDOFF 归档 1：D17–D40 明细（2026-12-08 ~ 2026-12-11）

## 局后关键分歧回合复盘（2026-12-11，D40）

- **单开一条链路**：`deviationTracker` 只判客观错并算比率，解释不了「按自己思路打但和当时建议不一样」。复盘要「建议 vs 实际」这种主观判据，故独立成 `src/core/postgameReview.js`，**不参与任何统计口径**（红线见 HANDOFF §3）。
- **局中只记录**：`flushTrackerPush` 每 100ms 喂 `{boardSnapshot, tactical, coachState}`，每回合存一行盘面简报 + 当时建议 + 实际打出的牌。**建议按签名 `T<原始回合>|` 校验**——静默重算不推 loading，旧回合 `ready` 会滞留，不校验就会把上一回合的建议算到这一回合头上。
- **分歧四类**（每回合只取一条，按序判）：`missed_lethal` / `pass`（有建议却没打牌、没点技能、没攻击）/ `core_missed`（建议第一步没打）/ `off_plan`（打的牌和建议全对不上且建议≥2 步）。
- **筛选**：`漏斩 > 中后期高费（T≥6 且≥6 费）> 前期`，同档靠后优先，去重后最多 **3 条**；无分歧直接返回空，调用方静默跳过、零请求。
- **赢局不算漏斩**：先被「对手回合开始」收口的回合带 `gameEnded=false`，`endGame` 按 `result === "win"` 清掉最后一回合的 `missed_lethal`。
- **局后一次请求**：独立超时 **18000ms**（不占出牌时间），Schema 锁 `{turns:[{turn,diff,takeaway}]}`；解析只认给过的回合号（编造一律丢弃），`diff` 40 字 / `takeaway` 30 字。
- **失败静默降级**：超时 / 离线 / 不合格 → 用记录里的「建议 / 实际」拼本地版（`source:"local"`，标题标「本地」），不弹错、不阻塞下一局。
- **UI**：复用主悬浮窗（零新增窗口）。有复盘就不缩回迷你条，面板顶部出「局后复盘 · 负 / 本地」卡片（T 号 + 建议 vs 实际 + 30 字要点），「收起」清状态并缩回迷你条；下一局 `game:create` 自动清空。
- **测试**：新增 `sections/18e-postgame-review.js` 十二组（三类分歧 + 优先级 + 3 条上限 + 无分歧跳过 + 赢局不误判漏斩 + 旧签名不串回合 + 只攻击不算空过 + Prompt + 严格解析 + 本地兜底 + 控制器降级/收起/清空 + 去重）。

## 黑暗帝国「拼装」随从解析 + Prompt 注入（2026-12-11，D39）

- **为什么必须做**：拼装产物（如 鸭妈妈 `EDR_492`）的 `cardId` 不变，但**牌面效果被组件替换/叠加**。教练只按 `cardId` 查文本，就会按原卡规划，实际效果可能完全不同。
- **日志三 tag 互为兜底**（实测）：`ASSEMBLED_MINION=1`（是拼装产物）+ `CRAFTABLE_SECOND_HALF_DBID=126892`（组件 dbfId → 暮光神锤 `CORE_OG_031`）+ `4973=169`（组件实体 ID）。**dbfId 优先**——组件实体打出就离场，dbfId 一直印在产物身上。
- **链路**：`tagApplier` 落 `assembledMinion`/`craftableSecondHalfDbId`/`assembledComponentId` → `parserViews` 挂 `assembled{dbId, componentId, componentCardId}`（手牌 + 场上随从）→ `compactAssembled()` 用 `dbfIdIndex` 反查 `{dbId, cardId, name}` → `formatCardDynamicState()` 输出 `[拼装:暮光神锤/亡语：召唤一个4…]`。
- **降级**：查不到就输出 `[拼装]`，**绝不塞牌号**（`CORE_OG_031` 对模型没意义），但保留「这牌是拼出来的」这条信息。`MAX_DYNAMIC_STATE_CHARS` 25 → **30**（拼装标注单独就 20 字）。
- **`text` 在格式化层补**：快照只带 `{dbId, cardId, name}`；`buildBoardSnapshot` 跑在 `trackerEngine` 里拿不到 `cardTextIndex`，硬透传会让 core 反向依赖文本库。
- **测试**：新增 `sections/18d-ai-coach-assembled.js`（18c 加完就 20.1KB 破线，拆出守红线）。

## AI 教练手牌三修：拆步 / 效果完整度 / 动态状态（2026-12-11，D38）

- **带逗号卡名不再被切碎**：`sanitizeCoachOrder` 拆步前先 `protectCommasInNames()`，把落在**完整牌名**（手牌 / 可攻击随从 / 地标）内的 `,`/`，` 换成哨兵 `\u0001`/`\u0002`，拆完还原。逗号兜底仍保留（模型偶尔用「，」连步骤），但 `伊瑟拉，翡翠守护巨龙` 永远是一步。渲染层 `renderOrder()` 本来就只按箭头拆，未改。
- **效果 22 → 58 字 + 全手牌注入**：`MAX_HAND_EFFECT_CHARS` 22 → **58**（22 字会把「消耗过 4 点法力值」这类触发条件整段砍掉）；`stripCardText` 另剥 `（还剩{0}点！）` 占位。`formatHandCard` 改为**给所有已知手牌补效果**（打不起的牌也可能是「先减费再打」的配合），`budget` 只决定压缩优先级；新增 `buildHandText(..., "all"|"playable"|"none")` 三档。Prompt 加「效果里写了触发条件就照做」。
- **数据源双轨**：主源 `card_texts.js`（627 张，覆盖不全）+ 兜底 `.preview/cards.latest.json`（8342 张，**只补缺的**，`text` 按 `@` 取第一段）。实测命中 **627 → 6652 张**，启动多花 ~120ms。`loadCardTextIndex` 返回 `{map, baseStats, ...}`；印刷身材由 `applyCardBaseStats()` 在 `loadOnlineData` 后补进 `dbf-map`（只补缺字段）。
- **Prompt 上限**：1350 → **1600**，极端 1600 → **1800**。超 1600 两级阶梯：①只砍「当前法力打不起」的效果；②效果全砍 + 压场面；最后 `clipText` 到 1800。实测满场满手（10×58 字）约 1500 字，**通常不触发**，纯安全阀。
- **手牌动态状态**：`tagApplier` 补 `ATTACHED`；`parserViews` 按 `CARDTYPE=ENCHANTMENT && ATTACHED=<目标ID>` 归堆挂 `enchantments`，并把附魔实体**剔出手牌区**。`compactHandCard` 增出 `atk`/`hp`/词条/`base{cost,atk,hp}`/`enchantments`。新纯函数 `formatCardDynamicState()` 只输出差量：`2费(原4费)`、`5/6(原3/4)`、`[圣盾/嘲讽]`、`[强化:黑暗之赐]`（附魔解析不出中文名就退化成 `[强化]`，绝不塞牌号），整体压 25 字，**无变化返回空串**。
- **测试**：新增 `sections/18c-ai-coach-state.js` 10 组；`18b` 第 9 组断言**反转为「打不起也要补效果」**。

## AI 教练读懂手牌效果 + 自主方案 C（2026-12-11，D37）

- **效果注入**：`cardTextIndex` 读 `card_texts.js`（键归一 `CORE_` 前缀，值剥标签/`$`），只读零网络、缺文件降级空 Map。`handManaBudget()` = `mana.avail + (手牌有幸运币 ? 1 : 0)`，同一预算同时喂「效果注入优先级」和「方案 C 超没超费」。
- **方案 C**：Schema `pick` 枚举 `["A","B","C"]`（`custom` 兼容旧输出 → UI「微调」）。`planCostWithinBudget()` 按「order 点名的手牌各算一张」计费，英雄技能就绪也算；超费 → **静默回退 A 并清空理由**（否则「A 的步骤配 C 的说法」）。UI 标题 `AI 教练 · 自主方案 (x.xs)`。
- **`num_ctx` 1024 → 2048**（1024 会把【备选】截掉；`ollama ps` 仍 5.0GB）；**超时 10s → 12s**（冷加载 9.3s）。**实测（7B）**：热延迟 0.8~1.5s；**9 次采样 0 次 pick C** —— 本地 A/B 已给具体步骤，模型倾向框架内微调；C 的价值是「模型真给出不同打法时不被判废」。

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
