# HANDOFF.md (2026-12-10)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（悬浮窗 + 双侧记牌窗）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload，双源选新。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **大文件的模块归属（2026-12-10 拆分）**：`powerParser` 只剩行管线/实体表/块解析——选牌状态机 `choiceParser.js`、tag 落库 `tagApplier.js`、阶段与结算 `gameLifecycle.js`、对外投影 `parserViews.js`（装配回 `PowerLogParser` 原型）；`trackerEngine` 的实体归类/卡牌行/元信息在 `entityScan.js` / `cardRowBuilder.js` / `cardMeta.js`；**`tacticalEngine`（Phase 1）拆出 `boardSnapshot.js` / `lethalSolver.js` / `playAdvisor.js`（已摘除体积豁免）**。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- 测试：`scripts/replay/index.js` 编排 `sections/01..19`；新用例进对应分节，工具放 `helpers.js`，跨节状态走 `ctx`（18 的用例较多，`18b-ai-coach-hand.js` 由 18 调用，守住单文件 20KB）。
- 历史细节查 `docs/decisions-tracker*.md`（D29–D37 全文、D1–D28 归档）与 `git log`；本文只留还在影响代码的东西。

## 1. 近期核心改动（更早批次见 §6 与 `git log`）

**AI 教练读懂手牌效果 + 自主方案 C（2026-12-11，D37）**

- **效果注入**：新增 `src/core/cardTextIndex.js` 读兄弟仓库 `deploy/output/card_texts.js`（627 张），键按 `normalizeCardId` 归一（`CORE_CS2_024`→`CS2_024`），值经 `stripCardText` 剥标签/`$` 后压到 22 字。**只读、零网络**；缺文件/坏文件一律降级成空 Map（教练退回只看身材），smoke 走空 Map 保持 hermetic。
- **只给打得起的牌补效果**：`aiCoach.handManaBudget()` = `mana.avail + (手牌有幸运币 ? 1 : 0)`，`formatHandCard()` 只对 `cost <= budget` 的牌追加 `：效果`。这个预算同时喂「补不补效果」和「方案 C 超没超费」，规则只写一处。
- **Prompt 上限**：常规 `MAX_PROMPT_CHARS` 1200 → **1350**，极端 `MAX_PROMPT_CHARS_EXTREME` = **1600**；超 1350 先走压缩路径（**砍效果文本**、保住场面与【备选】），仍超才 `clipText` 到 1600。新增「按牌面效果配合：先过牌/发现再花剩余法力、冻结高攻怪保命、战吼与法术联动，别只看身材拍怪」。
- **方案 C**：Schema `pick` 枚举 `["A","B","C"]`（`custom` 仍兼容旧输出 → UI「微调」）。`planCostWithinBudget()` 按「order 点名的手牌各算一张」计费（编重复牌不重复计），英雄技能就绪也算它的费用；超费 → **静默回退方案 A 并清空理由**（否则「A 的步骤配 C 的说法」）。UI 标题 `AI 教练 · 自主方案 (x.xs)`。
- **`num_ctx` 1024 → 2048**：Prompt 常规已过 600 字，1024 会把【备选】截掉；`ollama ps` 仍 5.0GB，热延迟未变差。**超时 10s → 12s**：冷加载实测 9.3s，10s 只剩 0.7s 余量，开炉石必然误杀。
- **实测（7B）**：热延迟 0.8~1.5s（median ≈1.1s）；**9 次采样 0 次 pick C** —— 本地 A/B 已给出具体步骤，模型倾向在框架内微调。C 的价值是「模型真给出不同打法时不被判废」，不指望它天天给。
- **测试**：`18b` 四条（效果注入且打不起的牌不补 / 索引归一与降级 / C 合法+超费回退+幸运币容差 / `num_ctx=2048`）；smoke 断言 `pick:"C"` 标题含「自主方案」；`18` 只改超时那一个断言。

**英雄技能降权 + 出牌步骤竖排（2026-12-11，D36）**

- **算分**（`playAdvisor`）：英雄技能基础分 1.6 → **0.6**（同费手牌最低 1.5，严格低于手牌）；只有**能补刀**（技能伤害 ≥ 残血随从，4.0+cost·0.4）或**对手 ≤12 血抢血期**（2.2+cost·0.2）才加分，其余靠 `curMana*3` 的费用项在没牌可打时填剩余法力。Prompt 同步加一句「优先打高效手牌，非补刀或空过不要硬点英雄技能」。
- **竖排**：`trackerCoach.renderOrder()` 按 `→` / `->` 拆成 `1. 冰川裂片` 式竖排，序号 `#94a3b8`、牌名 13px/700 亮白、行距 1.28；**协议不变**（JSON 与 `parseCoachResponse` 仍用 `→`），只在渲染层拆。
- **上限**：`MAX_ORDER_CHARS` 22 → **36**；`fitOrderText()` 改为**始终压缩**（剥「打出」/身材 `4/3`/费用括号、英雄技能归一），竖排每行只留牌名与动作。`syncHeight()` 读 `coachCard.offsetHeight`，自动变高。
- **测试**：`18b` 三条（同费优质手牌不点技能 / 残血抢血技能入选 / 空手填费）；smoke 断言 `#trackerCoachCard` 的 `.coach-order-step` 恰好 2 行。

**AI 教练默认模型升级 7B（2026-12-11，D35）**

- **默认**：`configStore.aiCoachModel` = `qwen2.5:7b`，`aiCoach.DEFAULT_OLLAMA_MODEL` 同步；`aiCoachModelUpgraded7b` 标记做**一次性迁移**（旧默认 3b → 7b，手改回 3b 后不会被再次覆盖）。设置抽屉仍可随时手改。
- **超时**：`DEFAULT_TIMEOUT_MS` 6000 → **10000**（7B 冷加载实测 8.85s，6s 会误超时）。
- **实测（RTX 3060 Laptop 6G，炉石未开）**：`ollama ps` = 5.0GB、`16%/84% CPU/GPU`；冷加载 8.85s；**盘面变化**的热延迟 median 1049ms / max 1494ms（同一 Prompt 重复测会命中 prompt cache，只有 1.3s，别拿那个数当结论）；发现三选一 max 907ms。
- **风险**：5.0GB 已吃掉 6G 的大半，炉石同时跑会把更多层挤到 CPU，实战延迟会高于实测；觉得卡就在设置里改回 `qwen2.5:3b`（迁移标记已置位，不会被顶回 7b）。

**AI 教练语气拟人化（2026-12-11，D34）**

- **人设**：`coachContext.COACH_PERSONA`（坐在旁边看牌的炉石老哥、说大白话、用炉石黑话）+ `BANNED_TONE_PHRASES`（有效解决/减少敌方威胁/同时留有后续/合理利用/提升胜率）写进两个 Prompt，**共用一处常量**；各带 2 句范例（出牌：先把嘲讽过掉再铺 / 别解了直接抢脸；发现：拿火球留着偷鸡 / 拿寒冰箭保命）。
- **温度**：`ollamaClient` 0.15 → **0.35**（JSON Schema 锁结构，抬温只改措辞）。
- **顺带修**：`order` 超长先 `compactOrderStep`（剥「打出」/身材 `4/3`/费用括号、英雄技能归一）再 `fitOrderText` 按 `→` 边界收；模型把模板占位符当 `reason` 返回时 `isPlaceholderReason()` 判空；发现 Prompt 改 `clipText` 保留换行（原来被压成一行）。

**AI 教练回合内「新牌入脑」重算（2026-12-11，D33）**

- **判定（纯 Node）**：`aiCoach.detectNewHandCards()` / `hasNewKnownHandCard()` 比对两帧 `me.hand`，只有「新 `entityId`」或「未知（无 `cardId`）→ 已知」算增量；打牌只减不增，不命中。
- **控制器**：换回合第一帧只建基线（该帧归 600ms 回合初触发）；之后新牌入脑 **500ms 合并防抖** → `_execute({ silent: true })`：不推 `loading`，保留上一条建议直到新结果回来，出结果照常触发 420ms flash。`!this._debounceTimer` 保证回合初窗口内的抽牌不重复排队。
- **门槛与开关**：`mana.avail > 0` 或新牌是**已知 0 费**牌才重算；`aiCoachEnabled && aiCoachAutoTrigger` 任一关闭即不生效；盘面指纹照旧去重（同手牌组合命中缓存不重发）。
- **优先级**：斩杀 `shouldSkipAiCoach` 先短路（红卡、不调 Ollama）；发现弹窗期间 `onDiscoverStart` 清掉待发重算并冻结基线，选完 `onDiscoverEnd` 后新牌进手自然触发一次。

**更早的 AI 教练批次（D29–D32，全文见 `docs/decisions-tracker.md`）**

- **链路**：`lethalSolver` 判斩杀 → `shouldSkipAiCoach()` 一票否决绝不调 Ollama → 非斩杀我方回合把 `playAdvisor.alternatives` 做成 A/B 选择题；发现/抉择另走 `discoverCoach`（`GENERAL` 2~4 选 1），触发瞬间 `abort()` 在途普通请求。
- **模块**：`aiCoach`（守门/指纹/Prompt/解析）+ `coachContext`（人设、攻守定位、AOE 预警、防复读）+ `discoverCoach`；`ollamaClient`（`format` JSON Schema + `keep_alive:"10m"`）+ `coachController`（600/500/120ms 三档防抖）。
- **防胡说**：`sanitizeCoachOrder()` 三道判废（数字链 `1-3-2-4` / 去数字标点后中文 <2 字 / 既无牌名也无动作词）→ 一律回退对应 `pick` 的本地 `alternatives` 中文步骤，模型原文不展示；兜底自带 `MAX_ORDER_CHARS` 上限，不会被二次切成半截 `…`；`reason` 22 字由 `trimNatural()` 在标点收口。
- **UI**：`#trackerCoachCard` 在右侧己方记牌窗顶部（斩杀红卡置顶 / 发现亮青 `#38bdf8` / 普通琥珀 + 420ms flash / offline 灰标）；`#tacticalStepsBox` 顶部一行 `.tactical-context`。

**已收口批次（D17–D28 + 体积债，全文见 `decisions-tracker-archive-2.md`）**

- **贴牌条**（D24–D25）：第四个窗口 `slotStrip`（`AGENTS.md:10` 一次性特批），`focusable:false` + 鼠标穿透常开；槽位比例按 1920×1080 截图量出（`choiceSlots.js` 里的常量**勿凭感觉改**）；窗口矩形 = 首尾卡外沿，底边 = 卡顶上方 `CARD_GAP(6)+FRAME_OVERHANG(20)` DIP、上限 80，**主进程定高度、渲染层 `bottom:0` 对齐**；拿不到炉石窗口矩形 → 主屏 bounds + `config.slotStripOffset{dx,dy}`；发现要 `GENERAL` + `CountMin=1 CountMax=1` + 正好 3 个带 `cardId`。
- **可读性 / 发现胜率**（D26–D28）：字号 17/13px + 胶囊底框；`MAX_STRIP_HEIGHT` 保持 80（瓶颈是「横幅下沿到卡顶」，1080p 71 DIP / 125% 51 / 150% 38），`< COMPACT_STRIP_HEIGHT(48)` 下发 `compact`；条显示起手时隐藏并清空 `#mulliganGrid`（判据是「条真的在显示」）；发现胜率只查本卡组，`≥100` 出胜率、`≥300` 出增益、`30~99` 小样本、`<30` 灰字 `无统计`（跨职业「6 张全空」是 top-80 截断，别再当 bug 查）。
- **回溯**：`RESET_GAME` 复用实体 ID，靠 `FULL_ENTITY - Updating` 覆写，`tracked.cardId` 优先于行内 `cardId`，否则旧牌名/旧 ID 会灌进选牌。
- **口径**：`cardRowBuilder` 的 `playedCards`（已出）与 `revealedCards`（已露面）**别合并**；奥秘候选 = 原型构筑 > 职业池，触发过剔除，费用对不上放宽不清空，`applySecretCandidates` 必须在 `predictOpponent` 之后。

**其余仍在生效的旧规矩**：`logLocator` 按盘符枚举 `{C..G}:\Battle.net\Hearthstone\Logs`（注册表是单点）；记牌器 `consumed` 与 `knownHand` 必须拆开（否则明牌被当已出、`remaining` 归零后整行消失），行数上限 活跃 ≤6 + 已出 ≤2 + `+N`，`oppDiscardCount` 只在 `cardId` 为空时计数；关键牌概率取整写进行内（`title` 在穿透窗口里弹不出来）；原型锁定 `confidence !== low` 时建立、换原型需 `hits ≥ 3` 且高出 2、`phase !== IN_GAME` 清空。

## 2. 真实未闭环待办

- **贴牌条真机目视（放大后）**：会不会压横幅、`slotStripOffset` 补多少；1080p 17px 够不够；125%/150% 缩放时 `compact` 档是否真的切过去。
- **兜底后 `reason` 与 `order` 不同源**：`order` 被换成本地步骤时，理由仍是模型原话，可能和步骤对不上（只影响措辞，不影响可执行性）。要根治等于连理由一起换、放弃模型判断，暂不做。
- **静默重算的「旧建议有效期」要真机看**：新牌进手后到新结果回来（最长 6s 超时）之间，卡片仍显示上一条建议，玩家可能照着旧建议出牌。若实战觉得误导，改成轻量 `loading`（推一次 `{status:"loading", silent}` 由渲染层决定保留还是变灰）。
- **7B 实战延迟未验证**：实测是关掉炉石跑的（`ollama ps` 已 `16%/84% CPU/GPU`、5.0GB/6G），开游戏后 VRAM 争用可能把更多层推到 CPU。第一次实战留意卡片是不是经常超时/变慢，必要时设置里改回 3b。
- **发现牌胜率的覆盖上限（已知边界）**：只查当前卡组 `发现牌胜率`（站点 A1 已扩到前 80 + 81~600 中 `≥30` 次），`30~99` 走小样本档 `发现 XX%·N`，`<30` 或查不到显示 `无统计`。
- **奥秘候选区真机目视**：`奥秘 3 爆炸符文 · 法术反制 · 复仇之像 +7` 会不会截断、三行同现时右窗高度是否可接受（92px 截断 / 行内 `%` / 趋势 `3→4→5` 已确认）。
- **偏差模型 v3 的验收标准**：「攒 5~10 局看留手胜率」不可证伪（1/3 留手密度下 10 局只有 3 个留手局）。新标准：**累计 ≥20 局后偏差率仍为 0 → 判据过窄，扩类**（候选：该解没解 / 该铺没铺）。
- **C 档（威胁提示）押后**，等样本观测有结论再评估——现在做等于把判断提前，没有证据支撑。
- **`boardRefresh` 被动观测**：`deviation-log.jsonl` 每条该字段 `null` = 不是在自己回合结束，`{used,manaFrom,manaTo,changed}` = 用了最终盘面。攒几局看 `changed: true` 出现几次，**别为验它专门凑局面**。
- 5 秒本地数据轮询 + 状态栏「本地 xx-xx」未真机验证。
- **3 局全输 + 0 偏差**说明这四类判据解释不了输法（曲线 / 节奏 / 留牌）。**这是设计边界，不是 bug，别再去「修」它。**
- **`main.js` 72.8KB（豁免中）**：`seedSmokeFixtureData` + `runSmokeTest` 约 35KB 可整体搬走；其余豁免文件 `app.js` / `deviationTracker.js` / `styles.css`。

## 3. 关键坑点 / 红线

- **两层证据权重不能给反**：对位 140~300 场（±8pp）vs 基准 1000~2000 场；小样本只能「提示」，不能「改判」。
- **节流推送 + 立刻结束 = 最后一帧丢失**：对局结束才用得上的盘面数值必须由 `endGame({finalBoard})` 自带，不能依赖上一次 100ms 推送。
- **对手挂奥秘时日志不泄露 `cardId`**：只能给候选，不能当结论写。
- **`zone === "SECRET"` 不等于奥秘**：任务/支线同样占这个区，唯一可靠判据是 `tag=SECRET value=1`。
- **贴牌条任何时候都不能吃鼠标**：`focusable:false` + `setIgnoreMouseEvents(true)`；`showSlotStrip` 每次显示都要重申一遍穿透，漏了玩家就点不了牌。
- **`ChoiceType` 只有 `GENERAL` 和 `MULLIGAN`**，没有 `GENERIC`。写错枚举名不报错、只是永远匹配不上（本机 36 次 `GENERAL`、0 次 `GENERIC`）。
- **发现选牌不能用 `CountMax` 当选项数**：`CountMax=1` 却有 3 个选项；收尾条件只有「块结束」和「已攒够 3 个」。
- **发现块后面没有 GameState 行**：`WaitThenShowChoices` / `EndCurrentTaskList` 之后要等玩家点完（实测 16 秒）。任何「等下一条 GameState 再定稿」都等于永不显示，必须靠非 GameState 行触发。
- **带 `cardId` 的选牌块属于本地玩家**（客户端知道自己的选项，对手是 `UNKNOWN ENTITY`）；`DebugPrintGame` 的 `UNKNOWN HUMAN PLAYER` 反而是对手，容易看反——用 `SendChoices` 只出现在本地方确认。
- **贴牌条槽位张数对不上就不贴**：坐标是量出来的固定位置，`layoutFor` 返回 `null` 时必须收起。
- **回溯复用实体 ID 时选牌括号里是旧值**：`RESET_GAME` 后 `DebugPrintEntityChoices` / `TAG_CHANGE` 会带旧 `entityName` 与旧 `cardId`，必须先用 `FULL_ENTITY - Updating` 更新实体表并让 `tracked.cardId` 优先于行内 `cardId`。
- **触发后的奥秘会拿到真 `cardId` 再进 `GRAVEYARD`**，不特判就会污染「已出」并白扣牌库。
- **`dbf-map` 的 `isDamage` 不能判 AOE**：火球术、寒冰箭、炎爆术同样为真，只有卡牌文本能分单体/群体——「随机对一个」是单体，「使你的所有随从变形」是自增益。**迷乱（攻防互换）按设计不进表**。
- **AOE 文本五类措辞缺一类就漏一批**：`对所有…`、`消灭…所有…随从`（绝命乱斗）、`随机分配到所有…`、`随机对两个…`、`将所有随从移回/变形`、`使每个随从随机攻击`；改规则后跑 `--review` 逐条核对。
- **生成物依赖兄弟仓库 `.preview/cards.latest.json`**（临时目录，可能被清理）：生成物已提交、运行时零依赖；重生成前先确认源文件在。
- **应用运行中会整体重写 `deviation-log.jsonl`**（`endGame` 用内存 records 覆盖），迁移数据前必须先退出应用。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存，否则测的是旧逻辑。
- 召唤失调是硬前置：当回合打出、无冲锋/突袭的随从不能攻击，`eligibleAttackers=0` 时豁免一切攻击类判定。
- `availableMana` 是「剩余法力」不是「总法力」；`dbf_map.cache` 的 `cost` 不可信（多张显示 0）。
- 日志 `tag=DEATHRATTLE` 不可靠；`CS2_017o` 是附魔不是随从；`missed` / `off_plan` 只作参考，不计偏差。
- **严禁**写兄弟仓库 `hearthstone-firestone-scraper`；`src/core/` 禁引 Electron 依赖。
- 本机 smoke 必须带 `env -u ELECTRON_RUN_AS_NODE` 前缀，否则 `electron .` 退化为纯 Node（`app.setPath` undefined）。
- **`HANDOFF.md` 自身受 20KB 钩子管**，加内容前先删旧的。

## 4. 测试状态

- `npm run replay:test`：退出码 **0**，1~19 节全通过（含 `19-discover-coach.js` `GENERAL` 发现/抉择解析与抢占竞态断言；`18` 节含纯数字/中文含糊/动作词不误杀/兜底长度 4 条防胡说断言；`18b` 含回合内新牌重算 6 组 + 默认模型迁移 1 组断言）。
- `npm run smoke`：退出码 **0**，自动 `app.exit(0)`（含右侧己方记牌窗 `#trackerCoachCard` 发现态↔普通态切换、离线渲染及斩杀置顶断言）。
- 真实 `userData` 未被污染：`match-history.json` 15 局（7 胜 8 负）；`deviation-log.jsonl` schema 2 共 7 条（0 偏差）。
- **`boardRefresh` 在真实数据里一条都没有**：那 7 局是旧进程写的，重启后新局才带，别当 bug 查。
- **赛制钉死标准**（D23）：`dataClient` 没有模式字段，狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归（20 条 PASS）/ `npm run replay:stream` 实时流模拟
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带前缀）；`npm run check:size` 体积钩子（提交时自动跑暂存区）
- `node scripts/gen-{aoe,secret}-spec.js --review` 规格表核对，只打印不写盘
- 已配置本地备份 remote `local` → `D:/backups/hs-mulligan-overlay.git`（裸仓库，`master` 已设 upstream）；提交完顺手 `git push local`

## 6. 历史批次索引

A–K（2026-12-08~09：数据源验证 / 留手门槛 / AOE 生成器 / `finalBoard` / 对位降级 / 三态 / 奥秘 / `logLocator` / 夹具拆分）见 `git log` 与 `decisions-tracker-archive.md`。

| 批次 | 一句话 | 决策 |
|---|---|---|
| L | 贴牌条：起手/发现贴到卡牌正上方（含从零补发现解析）+ 真机三修（`GENERAL` 枚举、非 GameState 行定稿、先手 3 张 + `FRAME_OVERHANG`） | D24–D25 |
| M | 体积债：`powerParser` / `trackerEngine` 拆 7 个模块（原型装配 + 664 帧等价自证），摘除豁免 | — |
| N | 可读性 17/13px + 胶囊 + `compact`；面板去重；发现牌胜率 + `CORE_` 归一化 + `无统计` | D26–D28 |
