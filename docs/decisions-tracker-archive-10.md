决策台账归档 10：D63–D69 明细（2026-12-12）

> 承接 [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。该卷已到 17,585B，D63 全文（约 2.3KB）迁入会破 18KB，按十进制口径新开本卷。
> D69 于 D71 收口时按同一口径从主卷迁入本卷（主卷需为 D71 让出 16KB 余量）。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D63 纯本地必杀线与最优随从交换（2026-12-12）

- **问题**：3B/7B 会把「3 场攻 + 寒冰箭」加错，也会把打不死的高攻随从当白吃推荐。D42 已有真斩杀搜索，但结果只在 `tactical` 里，没直接变成 Prompt 里的硬结论；随从交换仍让模型自己心算。
- **真值源不另起炉灶**：新建 `core/combatSolver.js`（零 Electron）。`detectLethal` 优先吃 `boardSnapshot.tactical.hasLethal/maxTotalDamage/lethalSteps`；没有 tactical 时把快照还原成 raw board 交给 `tacticalEngine.evaluateBoard`，复用 lethalSolver 的直伤表、法强、英雄技能与有界过墙 DFS。summary 限 45 字，`>= 敌方血甲` 才算，`差 1 血` 判否。
- **交换价值**：`suggestBestTrades` 只推本地能证明赚的：白吃（我方存活且击杀）、残血/低攻换高攻或嘲讽、活着破圣盾。目标攻击力照常反击；换不掉还白送一律不出。最多 2 条、总长 ≤55 字；已斩杀时直接返回空串，避免把模型带去多余解场。
- **Prompt 优先级**：`aiCoach` 在姿态行后注入 `【必杀线】...优先走斩杀路线，勿多余解场。`；否则注入 `【推荐交换】...`。1200 超线时先丢 `【卡组思路】` 与 `【习惯】`，再让战斗行，最后才走既有 1600/1800 压缩梯度；姿态与 steps 规则永不丢。
- **测试第 36 节**：3 场攻 + 寒冰箭（1 法强）斩 7 / 8 血判否、5 攻清墙 + 3 攻收脸、墙都没清掉不算、白吃、残血换 6/2 嘲讽、活着破盾、2/3 撞 5/5 与破盾白送均空、两条上限、必杀/交换双注入与两档预算守卫。
- **被否**：
  - 在 Prompt 里写「你自己算一下场攻和法术伤害」——正是本次要治的病。
  - `combatSolver` 自建第二套斩杀表 —— 会和 lethalSolver 漂移；复用 evaluateBoard 才只有一个真值源。
  - 简单把「全场攻 + 全场直伤」相加，不看攻击次数 —— 撞墙会消耗攻击次数，实测一张 5/2 撞完 2 血墙后不能再用同一张牌收脸；必须让有界过墙搜索算。
  - 推荐「先撞一下没换掉」的亏血交换 —— 模型会照做，白给节奏，宁可不提。
  - 已斩杀还塞推荐交换 —— 会诱导模型先解场，D63 的收益全丢。

### D65 单回合局部推演（2026-12-12）

- **问题**：D63 给必杀线/交换结论，D64 给出牌顺序，但 3B/7B 仍要自己拼「出牌 + 攻击」的完整回合结局；常出现先打直伤后拍法强、该换怪却盲目走脸。需要一个本地算过的最优终局结论。
- **轻量引擎，不另起搜路**：新建 `core/turnSimulator.js`（零 Electron、零网络）。`simulateTurnLines` 从 `boardSnapshot` 克隆内存副本，对 3~5 条候选各跑一遍：扣法力 → 随从进场（含身材/嘲讽/法强）→ 直伤/AOE 结算 → 战斗阶段（trade 先过墙并换掉高攻残血怪 / face 走脸）。候选由 `simulateFromTactical` 从 `tactical.playSuggestion` 的 A/B/C 派生，不重新搜索组合，避免与 D63 战斗行、D64 排序打架。
- **复用优先**：直伤表与费用用 `lethalSolver.DIRECT_DAMAGE_BY_NAME`（导出项，零重复定义）；AOE 用 `aoeSpec.getAoeSpec(cardId)`；法强加成把**在场随从自带 sp 也计入**（快照 `me.spellPower` 只含英雄/光环，不含随从，曾导致横扫少算 2 点）；斩杀得 `LETHAL_SCORE=100000` 自然压倒一切，不自建第二套斩杀表。
- **评分阶梯**：敌方死亡 > 双方存活场面攻血差（嘲讽/高攻/法强加权）×12 > 压低敌方血线 ×1.5 > 法力利用率 ×4。交换会结算反击（攻方也可能阵亡），避免「白吃」过于乐观。
- **Prompt 注入**：`aiCoach.buildCoachPrompt` 新入参 `turnSim`（外部可预注入，缺省从 tactical 现算）。只在**没有【必杀线】**时注入一行 `【最优推演】…`（≤55 字、防御性截断）；位置在 combatLine 后、习惯/攻略前；1200 预算让位顺序 playbook → habit → simLine → combat → 姿态/steps 永不丢。实测固定规则文本 <1200，加分行丢完攻略即达标，推演通常保留。
- **测试第 38 节**：斩杀路线得分 ≥100000 压倒、法强横扫清 2 怪胜过来火球走脸、3/3 换 5/2 得分高于盲走脸、空/畸形候选不抛错、无 tactical 回退、Prompt 注入与必杀线让位、超预算先丢攻略且 steps/JSON schema 保留、超长摘要截断。
- **被否**：
  - 在 turnSimulator 里重写斩杀搜索 —— 与 lethalSolver 漂移；斩杀靠内存结算后敌方血甲≤0 自然触发。
  - 让推演替代 D63【必杀线】—— 能斩杀时 D63 已给硬结论，推演重复只会抢 Prompt 位置。
  - 泛化解析 `steps` 中文字符串当动作 —— 脆弱易错；改用结构化 `plan.plays`。
  - 满手/法力不足仍硬打 —— 法力不够的动作跳过，不判废整条路线。
  - 交换不结算反击 —— 3/3 撞 5/2 不该满血存活，否则交换分虚高误导模型。

### D64 出牌顺序铁律：过牌前置 / 爆牌闸 / 法强先手（2026-12-12）

- **问题**：7B 会先把随从/法术拍光再想过牌，或先打直伤后拍法强随从，白亏节奏与伤害。F62/战斗行虽给了结论，但本地备选方案 A/B 的动作顺序仍只按费用升序 + D60 技能末位，没有「先找牌 / 先铺增益」的硬规则。
- **改动集中单点**：只在 `playAdvisor.sortPlayActions` 扩展档位（三处调用共用，不新开排序处）：① D60 抽牌技能前置；② D64 过牌/发现前置（`handCount<10`）；③ D64 法强/减费源先于伤害法术；④ D60 普通技能末位；⑤ 同档费用升序。伤害法术用 sub 键在同档内后置一档半，仍在普通技能之前。
- **爆牌闸**：`handCount>=10` 时取消过牌前置，回落到普通档按费用走 —— 满手先打低费牌腾位，绝不为了「先过牌」再爆一张。handCount 从 `planTurnPlay` 经 `formatAltOption` 透传；挂任务分支按 `handCount-1` 计。
- **标记来源 = 白名单 + 现成 tag，不写泛正则**：`cardIdIndex`（dbf-map）只有 name/cost/type/isDamage/isQuest，**没有 text**（文本在独立 `cardTextIndex`，此处未引入）。过牌/发现只认四个已核实的确定中文名（奥术智慧 / 愤怒 / 滋养 / 远古雕文）；法强复用 `lethalActions.SPELL_POWER_BY_NAME`（导出它，零重复定义）+ 手牌实体 `spellPower>0` tag；减费只放符文秘银杖。新增必须先核实 text，禁止关键词猜。
- **范围克制**：只做排序标记 + 爆牌闸，**不动**攻击侧（`boardTrades` / `combatSolver.suggestBestTrades`），避免与 D63 战斗行打架；**不做**任务进度 / 克苏恩身材喂入 —— tagApplier 只有 QUEST/SIDEQUEST 布尔标记，无 QUEST_PROGRESS / 成长 tag，parserViews 只产 activeQuestCardIds，拿不到数字，按「拿不到就先不做」排除。
- **测试第 37 节**：未满前置、9 张仍未满、10 张取消前置且低费牌在前、法强/减费先于伤害法术、满手不改变法强先手、与 D60 技能末位/抽牌技能前置共存、planInputs 标记端到端透传（含满手分支）。
- **被否**：
  - 用 `/抽|发现|法强|减费/` 泛正则匹配卡名或文本 —— 会误伤「抽到后…」「法术伤害翻倍」这类描述，与斩杀同口径宁可漏不误报。
  - 让 `sortPlayActions` 自己读 `cardTextIndex` —— core 依赖注入边界被破坏；文本源没透传进来，白名单足够。
  - 复制一份法强卡表到 planInputs —— 与 lethalActions 漂移；改为导出同一张表。
  - 满手仍强行过牌前置 —— 会多爆一张，正是要治的病。
  - 顺手做「先 Buff 再攻击」—— 属攻击侧，与 D63 交换行冲突，留到实战验货后再定。

### D66 Power.log 离线批量复盘与错题本（2026-12-12）

- **问题**：D63–D65 的三件套（tactical / combatSolver / turnSimulator）只在实时教练里跑，玩家打完一局没有「我哪里打错」的离线结论。需要一个纯 Node、不调 Ollama、不新增窗口/网络的批量复盘脚本。
- **复用解析管线，零改动解析层**：新建 `core/replayAuditor.js`（零 Electron）。用 `PowerLogParser.feedLine` 吃日志，`card:played` 事件拿玩家实际出牌（带 turn/controller），`getBoardState()` 拿 raw board；以 TURN tag 变化切回合、回合初克隆 raw board，回合末对手血用下一回合初血近似。`isMyTurn` 在部分 fixture 里不可靠（localPlayerId 推断失败），故我方 controller 用首个 card:played 的 controller 兜底。
- **三类错题**：① `missed_lethal` 本地 detectLethal 判可斩但回合末对手未死（用下一回合初血判）；② `order_issue` 手牌未满却先打法术后过牌、或先伤害法术后拍法强（复用 lethalSolver 直伤表与 lethalActions 法强表做白名单识别，不泛匹配）；③ `line_divergence` turnSimulator 最优首步与玩家实打首张牌不一致（附引擎推荐 vs 玩家实打对比）。三类都只报可证明的，完美回合零误报。
- **输出与 CLI**：`auditPowerLog` 返回 `{gameCount,turnCount,issueCounts,issues}`，`formatReport` 给中文错题本（计数 + Top 清单）。`scripts/audit-replay.js` 挂 `npm run audit:replay`，支持文件/目录入参、`--json`、默认扫本机日志目录与 fixtures；单文件损坏不影响整体。
- **测试第 39 节**：三类检出、真斩杀/首步一致不误报、空/null/损坏日志回退、真实 fixture 提取回合、中文报告结构、CLI 入参解析与日志收集。
- **被否**：
  - 靠 `isMyTurn` 上升沿切回合 —— 真实样本里常为 false（起手阶段 localPlayerId 未定），改用 TURN tag + card:played controller。
  - 在复盘引擎里重跑 Ollama —— 离线脚本必须零网络、零模型调用。
  - 用文字泛正则判断过牌/法强 —— 与 D64 同口径，白名单优先，宁可漏不误报。
  - 逐行解析日志自建状态机 —— PowerLogParser 已是唯一解析真值源，复用它才不会漂移。

### D67 离线复盘接入本地卡表索引（2026-12-12）

- **问题**：D66 的离线复盘 CLI 没传 `cardIdIndex`，`evaluateBoard` / `planTurnPlay` 只能靠 raw board 自带字段选牌，牌名/费用/类型信息不足，`playSuggestion` 常为空 → 路线分歧类错题检不出。运行时卡表由 dataClient 联网取 dbf-map，离线脚本不能联网。
- **复用本地三源，零网络**：`cardTextIndex.buildCardIdIndexFromLocal()` 复用本文件已有的 `resolveAllCardsFile` / `resolvePreviewCardsFile` / `resolveCardTextsFile` / `readRows` / `parseWindowAssignment`，按 D58 优先级 `cards.all.json → cards.latest.json → card_texts.js` 构建 `cardIdIndex`（cardId -> {name,cost,type,isDamage}）；type 映射为 M/S/W/L/H，id 走 `normalizeCardId` 归一。单源损坏跳过，全缺返回空 Map 不抛。实测加载 35,915 张。
- **透传链**：CLI 构建索引传入 `auditPowerLog`；`replayAuditor.analyzeTurn` 已把索引透传 `evaluateBoard` / `detectLethal` / `buildBoardSnapshot` / `simulateFromTactical` / `sameCard`，本批只补 CLI 入口，不动解析层。
- **测试第 39 节补**：带真实索引时 `evaluateBoard` 产生效 `playSuggestion`（结构化 `plan.plays` 非空）；玩家首步 ≠ 推荐首步时端到端检出 `line_divergence` 且详情含双方对比；无索引降级不抛。
- **真实日志验货观察**：接索引后重跑本机最新 `Power.log`（7 个我方回合）仍 0 错题——调试发现多数回合 `playSuggestion.plan.plays` 为空（回合初快照捕获时手牌/法力尚未结算完整），属 D66 的快照时机边界，不在 D67 范围。三类判定逻辑本身在构造用例上均已证明生效。
- **被否**：
  - CLI 里联网取 dbf-map —— 离线脚本必须零网络。
  - 在 CLI 里另写一份牌表解析 —— 与 cardTextIndex 漂移；复用它的 resolve/readRows 才是单一真值源。
  - 覆盖已有索引项 —— 全量表优先，旧 payload 只补缺，避免低优先源污染。

### D68 修复离线复盘的回合初快照时机（2026-12-12）

- **问题**：D66/D67 在 TURN tag 上升沿抓回合初快照，但那一刻法力常未刷新（RESOURCES tag 更晚）、有时回合初抽牌也没结算；`evaluateBoard` 因此选不出牌，`playSuggestion` 空 → CLI 误报「空过 / 路线分歧」。实测全扫 6 份日志出现 2 条「推荐冰川裂片·理由空过」的假分歧。
- **改为首张出牌前抓拍**：`extractTurns` 逐行 feed，在 feedLine **之前**记 `prevRaw`（含未离手手牌）与 `manaOfPlayer(parser, ctrl)`（从 `parser.players` 直接算 `resources+temp-used-overload`）。当本行 `card:played` 触发且是该回合首张我方牌时，用 `prevRaw` + 真实法力覆盖定死回合初快照——此刻法力已刷新、抽牌已结算、首牌未扣费离手。纯空过/只走脸的回合无 card:played，兜底用回合内 `fallbackByTurn` 的最新快照。
- **法力不能用 getBoardState().availableMana**：真实日志里 `localPlayerId` 推断常失败（undefined），导致该字段恒 0；`parser.players` 里的 resources/resourcesUsed 才准，故新增 `manaOfPlayer` + `applyManaToRaw` 覆盖。
- **空过护栏**：`analyzeTurn` 报 `line_divergence` 前，若引擎 `playSuggestion.steps` 为空、summary 含「空过/结束回合」、或 sim 推荐首步是「无/空过」占位、或 sim.summary 含空过，一律不报——快照残缺时推荐不可信，宁可漏报。
- **测试第 39 节补**：基于真实 fixture 合成「TURN 跳变法力=0 → 刷新到 6 + 抽一张 CS2_023 → 打首张 CS2_029」序列，断言快照是满费 6、含新抽牌、首牌仍在手，且记录首张出牌；空过 tac 不误报分歧。
- **被否**：
  - 继续用 TURN 上升沿快照 —— 正是本次要治的残帧根因。
  - 用 `getBoardState().availableMana` —— localId 推断失败时恒 0，不可信。
  - 空过推荐也报分歧 —— 那只是快照残缺的假阳性，会误导玩家。
  - 在事件回调里抓快照（牌已离手）—— 费用已扣、手牌已少一张，不是回合初局面；改在 feedLine 前抓。

### D69 功能瘦身：复盘入口统一（2026-12-12）

- **问题**：局内 `deviationTracker` + `deviationReport` 做客观偏差统计，局中 `postgameReview` 做局后复盘卡，与 D66–D68 的 `npm run audit:replay` 三类错题重叠；三套口径并存会让玩家不知道信谁，也持续吃掉主进程 / 渲染层维护面。
- **取舍**：删除 `src/core/deviationTracker.js` / `deviationReport.js` / `postgameReview.js`；清理 `main.js`、`parserEvents`、`trackerPush`、IPC、preload，以及渲染层战绩抽屉的偏差页签与复盘卡 UI / 样式。`matchHistory` 的基础胜负与对局历史保留；`replayAuditor.js`、`scripts/audit-replay.js`、`npm run audit:replay` 一字未动，成为唯一复盘入口。
- **保留正向习惯记忆**：D55 的「只记做对了什么」不是偏差账本。观测点抽到 `habitMemory.HabitObserver`（`onState` / `onCardPlayed` / `onDiscoverStart` / `endGame` / `reset`），`parserEvents` 与 `trackerPush` 只喂它；`HabitMemory.recordGame` 与 `buildHabitAnchor` 与出牌 Prompt 锚点保持原样。**（D70 已整体移除，本条仅留历史。）**
- **测试收口**：删除 replay 的 `10a` / `10b` / `18e` 三节并同步 `index.js`；`21` / `22` / `23` / `24` / `26` / `27` / `28` 节 stub 改为 `habitObserver` 或战绩专用；smoke 删除偏差报表 DOM 与局后复盘卡断言，PASS 行同步。第 39 节离线复盘测试完整保留。
- **验收**：`replay:test` 1~39 全过（结尾 `reg.exe` 沙箱拦截为已知噪声）；`smoke` PASS，`hotkey=registered`；`check:size` 165 文件全 ≤20,000B、豁免 0。已自动滚动归档 D67 至 `decisions-tracker-archive-10.md`。
- **被否**：
  - 只删复盘卡、留偏差统计当「统计」—— 两套复盘入口仍并存，口径继续打架。
  - 把 `HabitObserver` 塞回 `deviationTracker` —— D69 要删的正是那本「做错了什么」的账，复用会把旧口径带回来。
  - 把离线 CLI 改成 IPC / 窗口调用 —— 等于重新引入主进程耦合，违背零新增窗口、零额外网络的离线原则。
