# 决策归档 13：D77 双路线对比 + D78 跨回合规划 + D79 实战止血（2026-12-12）

> 承接 [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。D78 收尾时 `decisions-tracker.md` 已 13,285B，
> 写入 D78 会破 16KB，按十进制口径把 D77 整段迁进本卷（主卷只留一行指针）。结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D77 双路线对比与强制取舍理由（2026-12-12）

- **问题**：D65 的推演只回「最优那条」，玩家看到的是结论、不是判断过程。高分段真正难的不是「打哪张」，而是「为什么不走另一条」——尤其解场还是抢脸、全交还是留牌这两种取舍，走错了整局就歪了。7B 又只会复述主推线，从不解释被放弃的那条。
- **方案**：新增 `lineComparator.js`（纯 Node），复用 `turnSimulator` 的候选与评分，不重跑结算：
  - `turnSimulator` 侧只加两个能力：`lines` 数组（全部已结算路线按分降序，带 `metrics` 快照）与 `lineMetrics`（血线 / 场攻 / 随从数 / 剩余手牌与法力）；`applyPlay` 顺手把手牌副本扣一张，否则「留了几张牌」永远算不出来。
  - **意图四轴**：`board` 解场控场（解掉 ≥3 点敌方场攻）> `face` 抢脸压血（打到 ≥3 点脸且多于清场）> `hold` 留牌防返场（花 ≤1 张且留 ≥2 费）> `tempo` 全交节奏（都不极端）。轴不同即视为「战术意图明显不同」。
  - **备选筛选**：先按轴挑（保证 `解场 ↔ 抢脸`、`全交 ↔ 留牌` 这类真分歧），挑不到才退到量化差值（脸伤/4、清场/2、留牌/2、站场/2 取最大，≥1 才算实质分歧）。同签名（收尾策略 + 牌名多重集）先去重，所以「同一套牌换个顺序」不会被当成备选。
  - **静默三态**：`tactical.hasLethal`、主推线自己把对面打死、所有路线无实质分歧——任一成立即 `alternative = null`、`promptBlock = ""`，Prompt 一个字都不多。
- **注入与强制取舍**：`【备选对比】` 块紧跟 `【定位】`（D75）与 `【读牌】`（D76）之后，格式是 `A=解场控场(横扫+换场)：敌场攻0、敌血22、留牌2；B=抢脸压血(...)：…。差：A 少留 4 点敌方场攻、B 多打 6 点脸。`（≤92 字）。有备选时才追加一条约束：`steps` 之后必须给 `tradeoff` 字段，写「取舍：不选[备选线]，因为[具体理由]」，40 字内、平实人话。
- **取舍句三源收口**（`tradeoffLine.js`）：模型可能写在 `tradeoff` 字段、也可能混进 `steps` 某一条或 `reason` 里——统一抽取并从原处删掉（steps 只放操作命令）；模板占位（`不选[备选线]，因为[理由]`）与带术语（评分/权重/路径）的一律拒收。模型彻底漏写时，`coachController` 用 `lineComparator.buildFallbackTradeoff` 的纯规则句补齐，保证每个有备选线的回合都有理由可看。
- **兜底理由的优先级**（都不写评分）：备选是抢脸且主推真解了场 → 「对面还有 N 点场攻没解，先清场更稳」；备选是留牌且主推多花牌 → 「少打 N 张场面就压不住」；备选是解场而主推打了更多脸 → 「多打 N 点脸不如先把场站住」；其次读牌判定对面可能返场、我方是防守方；最后才是通用句。
- **顺手拆文件**：`aiCoach.js` 已 19,284B，塞不下取舍解析——把 `parseCoachResponse` / `planCostWithinBudget` / `COACH_PICKS` 整体搬进 `coachResponseParser.js`（口径逐条不变），`aiCoach` 只 re-export，旧引用与测试一行不用改；搬完 15,628B，再加 D77 的 schema 字段与两条注入仍有充足余量。
- **踩到的坑**：
  - 敌方场攻**不能**复用 `tacticalPosture.boardAttack`——那里按 `rem`（还能攻击几次）算，对手随从在我方回合 `rem` 恒为 0，会把威胁算成 0；对比器另写 `boardAtkOf` 只认身材。
  - `simulateFromTactical` 会给每条候选 × 两种收尾策略各跑一次，同一条线出现 4 次；不去重就会把「自己」当备选。
  - 推演只跑一次：`coachController` 先算 `turnSim` 再同时喂给 `【最优推演】` 与 `【备选对比】`，两处各算一遍会出现「推演说 A、对比说 B」。
- **测试**：新增 44 节（解场 vs 抢脸意图与差值 / 交资源 vs 留牌手牌差 / 必杀与唯一出牌静默 / Prompt 顺序与单路线零字数 / 取舍三源抽取与占位术语拒收 / 控制器兜底与模型原话优先 / 卡片独立一行）。
- **验收**：`replay:test` 44 节全过；`smoke` PASS；`check:size` 180 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 让模型自己列出两条线再打分 —— 1200 字预算里塞两条完整路线，7B 会把盘面细节全忘掉；本地算好只给它「A/B 各三个数字 + 一句差」，反而更好用。
  - 把备选线也写进 `steps` 当「方案 B」——那会把「一条命令一个元素」的协议弄脏，且玩家真正要的是「为什么」，不是第二份步骤。
  - 备选挑「第二高分」就完事 —— 第二高分常常只是同一条线换个出牌顺序，讲出来的取舍句是假问题；必须先过意图轴。
  - 取舍句直接由本地生成、完全不问模型 —— 模型看过盘面细节，理由能更贴（例如「他手里捏着群解」）；本地只做漏写时的兜底。

### D78 跨回合规划（B）：核心组件保留权重 + 0 费跳费前置 + 信息牌前置（2026-12-12）

- **问题**：D77 解决了「为什么不走另一条线」，但推演本身还在犯两类低级错：① 把 8 费终结牌 / 组合技组件当普通白板凑费裸拍，五回合后才发现赢点早就交了；② 出牌顺序倒着打——幸运币 / 激活 / 伺机待发排在它要喂的法术**之后**（D68 复盘扫出来的典型错题），信息牌也常被压到最后一手。
- **方案**：新建 `turnOrderRules.js`（纯 Node，9,0xxB），只给 `turnSimulator` 补两条规则，自己不算分、不结算：
  - **保留权重**：核心牌来自 `deckProfile.topCards`（D75 已含 `playbook.coreCards` 人工覆盖层），配合锁来自 `playbooks.json` 的 `comboLocks`（`buildDeckProfile` 原样带出）。裸拍核心牌扣 `PENALTY_CORE=18`，拆配合（锁里只交一半）扣 `PENALTY_COMBO=12`，多张命中取 `max` 不叠乘、上限 `MAX_PENALTY=24`。
  - **三种豁免**（任一命中即 0 分）：① 这条线打死对手（`lethal`，终结牌当然该交）；② 危急防守（`myHp ≤ DANGER_HP=12` 或被对方场攻直接压死）；③ 该牌是解场牌（`REMOVAL`/`AOE`）且本回合确实解掉了随从（`boardKill > 0`）。
  - **出牌顺序委托 D64**：不另写排序器，调 `playAdvisor.sortPlayActions`（过牌/发现前置、法强减费源在伤害法术之前、同档费用升序），本模块只补两件它没有的事——0 费跳费**强制拉到最前**（追加最前档），爆牌闸从 10 收紧到 `HAND_ROOM=9`。
  - 七标签 → D60/D64 标记的映射只做一次：`VALUE_CHAIN → isDrawOrDiscover`、0 费跳费 → `isSpellPowerOrDiscount`、`FACE_DMG → isDamage`、`type==="HP" → isHeroPower`。
- **接线**：`buildOrderContext` 整回合只算一次（手牌数 / 危急判定 / 核心牌与配合锁），所有路线共享；`coachController` 把 `ctx.deckProfile` 与 `ctx.cardTextIndex` 透传给 `simulateFromTactical`。缺 `deckProfile` 时规则表为空 → 不排序、不扣分，老单测与 `replayAuditor` 完全不受影响。
- **踩到的坑**：
  - `constants.normalizeCardId` 会剥掉 `CORE_` 前缀（`CORE_BIG → BIG`），测试夹具别用这个前缀，否则断言与存储值对不上；cardId 与牌名**都要进表**（日志里两种都可能只给一个）。
  - 手牌数**未知**不等于「未满」：`sortPlayActions` 把 `handCount=0` 当未满照样前置，所以 `orderPlays` 在 `ctx.handSize == null` 时干脆不声明 `isDrawOrDiscover`，宁可不排也不猜。
  - 费用未知的牌（`simulateFromTactical` 里的随从常常没 `cost`）会被「同档费用升序」顶到最前，把 39 节「路线分歧」的推荐首步从「奥术智慧」变成随从——排序副本里给未知费用填 `99` 兜底，只影响这一层。
  - 保留惩罚**不能**叠乘：一条线同时裸拍两张核心牌时仍只扣 24，否则一条本来正确的线会被压到空过之下。
- **测试**：新增 45 节（规则表 cardId/牌名双命中与 ≥2 张才算锁 / 裸拍扣分与上限 / 配合锁拆半 vs 全交 / 必杀与危急双豁免 / 0 费跳费最前且端到端路线硬币先行 / 信息牌 <9 前置与 ≥9、未知不前置 / 缺省降级）。
- **验收**：`replay:test` 45 节全过；`smoke` PASS；`check:size` 182 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 在 `sortPlayActions` 里直接加「0 费跳费」档 —— 那是 D60/D64 三处共用的单点，`planTurnPlay` / `formatAltOption` 都会跟着变，为一个只在推演里需要的前置去改共用排序，收益不抵风险；改成在本模块追加最前档。
  - 给核心牌做「手牌留存加权」而不是扣分 —— 留存已在 D76 的读牌侧（对手视角），自己这侧扣分更直接：分数一降，`lineComparator` 自然会挑出「留组件线」当备选。
  - 危急判定复用 `tacticalPosture` 的阈值 —— 那里是四态定调用的，口径比「这回合会不会死」宽；`turnOrderRules` 只认 `血线 ≤12` 与 `敌场攻 ≥ 我血线` 两条硬线。

### D79 实战止血：同名牌独立结算 / 封堵纯技能误推 / 抽象空话拦截（2026-12-12）

- **问题**：真机复盘里三件事一起把教练带沟里——① 手里两张同名牌在 Prompt 里各占一条，7B 把第二条当重复项忽略，推演侧又被组合搜索按「牌名+费用」去重，双愤怒 / 双横扫连打推不出来；② D78 的裸拍扣分把 4–5 费体系随从也算了进去，一扣就把「正常出牌」压到「只点英雄技能」之下；③ 模型失败时只回错误态，或输出「优先解场 / 稳住血线 / 合理分配费用」这类没有任何牌名的空话，玩家拿不到可执行步骤。
- **同名牌按实体**：`turnSimulator.cloneState` 给手牌副本带上 `entityId`（`c.id || c.entityId`），`consumeHand` 先按实体 ID 找那一张，找不到才退回牌名 / `cardId`；`simulateFromTactical` 把 `p.id` 透传成 `entityId`。上游 `playAdvisor.searchBestCombo` 的 `seenAtDepth` 与 `comboSignature` 从 `${cardId||name}:${cost}` 改成 `实体 id:费用`——那才是真正的去重源头，只改 `turnSimulator` 没用。Prompt 侧 `cardLineFormat.buildHandText` 按牌名分组，同名牌并成 `2费愤怒×2`：既省字数又让小模型看见数量。展示合并与推演分实体是两件事，互不干扰。
- **保留名单收紧**：`turnOrderRules.buildRetentionRules` 只把 `cost >= CORE_MIN_COST=6` 的 `topCards` 放进核心集合；1–5 费过渡怪即使被画像点名也不扣裸拍。低费核心若真该留，走 `playbooks.comboLocks` 的拆配合路径（D78 已有），不在这里叠加。
- **纯技能空过扣分**：新增纯函数 `heroOnlyPenalty(plays, boardSnapshot)`——仅当整条线都是 `type==="HP"`、且手牌里有 `0 < cost <= 当前法力` 的非技能牌时扣 `HERO_ONLY_PENALTY=12`；没牌可出时不罚，避免误伤被迫空过。放在 `turnOrderRules` 而不是 `turnSimulator`，后者已 19KB，塞不下。
- **具体性硬校验**：`coachResponseParser.hasConcreteStep(steps, boardSnapshot)` 在「有可出手牌或有可攻击随从」时要求 steps 至少命中一个真实牌名（手牌 / 我方场 / 敌方场），或写出带身材的具体交换（`解 3/2`）；全是抽象空话直接返回 `null` 判废。场面未知不拦，口径同空场反幻觉。
- **判废兜底**：新模块 `fallbackSteps.buildFallbackSteps(turnSim, tactical)` 把 Line A 的 `bestLine.plays` 翻成「打出 X」/「点英雄技能」，再从 `tactical.playSuggestion.steps` 补回带目标的交换命令。`coachController` 在模型 `offline`/`timeout`/`error`/`invalid_format` 且兜底步骤非空时，直接发 `status:"ready"`、`pick:"A"`、`fallback:true` 的具体线；只有连 Line A 都没有才保留原错误态。
- **Prompt 减负**：把两条最长的规则行压紧，同时补上「steps 每一步必须写出具体牌名或随从名，禁止『优先解场/稳住血线/合理分配费用』这类空话」。`【定位】`/`【读牌】`/`【备选对比】` 三块的**前缀与顺序不动**——它们是测试与 7B 的定位锚点，冗余从相邻指令行里削。
- **踩到的坑**：
  - `playAdvisor` 原 19,560B，改完只剩 440B；`turnSimulator` 加实体判定直接破 20,291B——所有新增判定都挪进 `turnOrderRules` / 新模块，别再往这两个文件塞。
  - `buildHandText` 只按牌名分组（展示口径），不能按 `cardId`：同一张牌的普通版与衍生版名字相同却可能费用不同，合并后再标 `×2` 会把费用差抹掉；真要区分就保留两条。
  - Prompt 一改长度，32 节的 1200 临界夹具与 36 节的战斗行夹具全部失准；修夹具而不是回退规则，但「steps 每条一句直白操作命令」「按牌面效果配合」「除非需要抽牌或补刀解场」这些协议关键词被测试钉死，必须原样保留。
  - 纯技能扣分不能只看 `plays.length===1`，双技能 / 技能+空动作都要覆盖：`every(type==="HP")` 才稳。
- **测试**：新增 46 节（两张愤怒逐张扣费打脸且 Prompt 标 ×2 + `planTurnPlay` 仍给两条 / ≤5 费不进核心名单且正常出牌压过纯技能 / 有牌时纯技能吃 12 分与无牌时不罚 / 空话判废与真实牌名放行 / 控制器判废后 ready + 具体牌名与交换目标）。
- **验收**：`replay:test` 46 节全过；`smoke` PASS（本机已有实例时 `hotkey=busy-nonfatal` 属正常）；`check:size` 185 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 把「只点技能」直接判废整条路线 —— 万一手里真一张都打不起那是唯一合法动作；改成只在有适费手牌时扣分。
  - 让模型自己在失败时补一句「我在做什么」—— 判废恰恰说明它输出不可信，本地硬算的比它编的更可执行。
  - 把同名牌在 Prompt 里拆成 `愤怒(1/2)` 加序号 —— 7B 对这种标注照样看成一张，不如直接写 `×2` 直观。
  - 为同名牌去重去改 D64 的 `sortPlayActions` —— 那个单点三处共用，风险远大于收益（D78 已否过一次）。
