# 决策归档 14：D80 权重自学习 + D81 2 层反推（2026-12-13）

> 承接 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。D81 收尾时 `decisions-tracker.md` 已 15,902B，
> 写入 D81 会破 16KB；archive-13 已 14,790B 再迁 D80 会破 18KB，按十进制口径新开本卷（主卷只留一行指针）。

### D80 权重自学习飞轮 + 裁判模式（Judge-Model）+ 简单回合短路（2026-12-13）

- **问题**：D78/D79 之后教练的判断力够用，但三个结构性问题还在：① 手感常数散在 `turnSimulator` / `discoverScorer` 里，玩家实际怎么选完全没被记录，系统不会从对局里变强；② 简单回合（必杀 / 只有一条路 / 手里没牌）也要等一次 7B 推理，慢且纯属浪费；③ 复杂回合让 7B 重写 `steps`，它算错费、漏同名牌、写抽象空话的老毛病只能事后拦，拦不干净。
- **权重外置**：新增 `weightStore.js`（纯 Node）——按 `aggro / tempo / combo / control` + `default` 五桶存一份扁平权重，覆盖推演侧的 `simBoardDiff` / `simFacePressure` / `simManaEff` / 随从身材与法强嘲讽系数、保留惩罚 `retainCorePenalty` / `retainComboPenalty` / `retainMaxPenalty`，以及发现侧四档标签权重与 `discQuestBonus`；外加 5 个偏好系数 `prefFace` / `prefBoard` / `prefHold` / `prefMana` / `prefPresence`（默认 1.0 = 中性）。
  - **不进表**：斩杀置顶 `LETHAL_SCORE`、合法性校验（法力不够的动作跳过）、防爆牌红线、英雄技能空过惩罚——这些是铁律，学习器碰不到。
  - 读取口径：文件缺失 / JSON 损坏 / 字段不全 → 逐项回退默认（缺哪个补哪个，没给的分桶整体默认），所以没跑过学习器的机器与旧单测行为完全一致。
  - 写盘：`saveWeightsWithBackup` 先复制 `.bak` 再写新版本；`rollbackWeights` 只从 `.bak` 恢复，绝不删当前文件。
  - 接入：`turnSimulator` 打分拆到新模块 `turnScoring.js`（它自己也快 20KB 了），按 `opts.deckProfile.speed` 取桶；`discoverScorer` 把四档标签权重改成 `DISC_KEYS` 映射 + `buildTagWeights`，`slotAdvisor` 传 `deckProfile.speed`；`turnOrderRules` 的保留系数与 `prefHold` 相乘。
- **简单回合短路**：`judgeMode.shortCircuitReason` 三态——`tactical.hasLethal` / `lineComparator.alternative === null` / 手牌无牌可出，任一命中就 0 模型调用，直接发 `status:"ready"` + `fallbackSteps` 硬算具体线，带 `shortCircuit:true` 与 `shortReason`。
- **裁判模式**：有 Line A/B 实质分歧时切精简 Prompt（`buildJudgePrompt`）——只留【定位】【读牌】+ 对比块 + 一行局面，不喂手牌效果文本、不带负向禁令清单，整段 ≤520 字；输出协议压到 `{"pick":"A"|"B","reason":"25字内","tradeoff":"取舍：…"}`，schema 用 `JUDGE_JSON_SCHEMA`。**`steps` 100% 由 `buildFallbackSteps(turnSim, tactical, lineId)` 从选定路线（A 或 B）生成**，模型再也碰不到牌序。模型超时 / 格式异常 / 选中的线取不到步骤 → 无缝落回 Line A 兜底。
- **偏好采集**：`preferenceCollector.js`（纯 Node）——回合内 `recordTurn` 记候选线签名与归一化特征（`face` / `board` / `hold` / `mana` / `presence`，全部 0..1）；回合结束 `observeTurn` 用实际牌名多重集比对：命中 Line A 记「采纳」不产样本，命中别的线则生成 `winnerFeatures > loserFeatures` 样本；对局结束 `finishGame` 按胜负加权（胜 1.0 / 败 0.4）追加 JSONL。全程 try/catch，写盘失败静默。
- **学习器**：`weightLearner.js` 纯 JS Pairwise 逻辑回归——`sigmoid(w·(x_win − x_lose))`，梯度 `lr*(g*diff − l2*(w−default))`。三道护栏：① L2 回拉默认值；② 所有系数夹在默认值 `[0.65×, 1.35×]`；③ 确定性 8:2 留出，只有新权重在 20% 校验集上一致率**严格更高**且样本数 ≥12 才落盘，否则输出 `no_holdout_gain` / `not_enough_samples` 拒绝覆盖。CLI `npm run coach:learn` 支持 `--dry-run` / `--rollback` / `--dir`。
- **踩到的坑**：
  - `coachController` 加短路与裁判后直接 21.9KB 破线——把「短路 / 裁判 / 全量」三态派发整体拆进 `src/main/coachDispatch.js`，控制器回到 19.9KB；顺手把攻防定位与读牌计算（`buildCoachSignals`）也搬过去。
  - `turnSimulator` 也只剩 300B 余量，打分与量化拆成 `turnScoring.js` 才装得下权重读取。
  - 短路一上线，`18 / 18b / 44 / 46` 里那些「应请求 1 次」的控制器夹具全部变成 0 次——它们考的是触发与缓存，必须注入一份「留牌 vs 抢脸」的固定推演让分歧成立，而不是回退短路规则。
  - 裁判模式下 `buildBoardSignature` 缓存仍然按盘面算，同一盘面重复请求直接命中缓存，不会再跑一次裁判。
- **测试**：新增 47 节（权重缺失/损坏/缺字段回退 + 读写与 `.bak` 回滚 / 短路三态 0 调用 / 裁判只取 pick-reason-tradeoff 且 steps 复用 JS 牌名 / 偏好采集采纳与分歧 + 胜负 1.0-0.4 + JSONL 字段 / 学习器收敛与 `[0.65,1.35]` 限幅 + 无提升与样本不足两道拒绝）。
- **验收**：`replay:test` 47 节全过；`smoke` PASS；`check:size` 193 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 让学习器直接改 `simBoardDiff` 这类业务常数 —— 数值语义不同（有的是分/点，有的是乘数），混在一个梯度里必然学歪；改成只学 5 个无量纲偏好系数，再由它们乘到对应成份上。
  - 裁判模式仍让模型输出 `steps` 再校验 —— 那等于把 D79 的拦截重做一遍；直接不给它写步骤的机会最干净。
  - 短路条件加上「剩余法力为 0」 —— 0 费牌与英雄技能仍可行动，会误判成空过。

### D81 纯本地 2 层反推（Expected Minimax）：反杀 / 白吃 / AOE 清场预期（2026-12-13）

- **问题**：1 层推演只看「我打完这回合场面多好」，于是「贪脸不留墙」「铺满打空手牌」这类线永远虚高——对手下回合一个反杀或一张群解，前面攒的优势一次性清零。真机复盘里最典型的两类错就是「明明会被反杀还在抢脸」和「铺满被 7 费群解」。
- **方案**：新增 `oppCounterSim.js`（纯 Node）。对 1 层去重后的 **Top-5** 路线，用「我方走完这条线之后的盘面 + 对手下回合法力 / 手牌数 / 原型速度 / D76 群解预警」再算一层预期损失：
  - **反手 A 被反杀**：对手存活随从视为下回合全动（`rem=1`），叠加直伤缓冲（快攻每张 2 点、combo 1.5、其余 1，快攻再 +2，上限 9）；嘲讽血量按「吸收多少伤害」抵扣，穿透后 ≥ 我方剩余血量即判 `lethalRisk = 70 + 溢出`。这是**铁律**，不乘任何可学习系数。
  - **反手 A2 白吃交换**：对手怪能吃我方怪且自身存活（`foe.atk >= my.hp && foe.hp > my.atk`）时，按被吃随从的场面价值（攻 + 半血）折算 `tradeLoss`。
  - **反手 B 群解**：`oppNextMana >= 4 && oppHandCount >= 2` 时按费用档虚拟群解（4–5 费打 2 / 6–7 费打 3 / 8 费+打 4），被清随从数 ×8 + 场面价值，再乘风险系数：`expectAoeThreat` 或对手 control/combo → 0.65，其余 0.25；我方 ≥3 只且手牌 ≤1（打空）再 ×1.5，让「留牌防清场」反超「无脑铺满」。
  - **反手 C 单核**：只剩一只 ≥5 攻随从且对面有费有牌时，按原型给 8 分左右的单解折损。
  - 总惩罚封顶 90，避免一条线被扣穿。
- **输出与接线**：`{ counterPenalty, lethalRisk, aoeLoss, tradeLoss, counterRiskTag }`（标签 15 字内，如「下回合有被反杀风险」「7费易吃群解」）。`turnSimulator` 对 Top-5 计算后 **最终分 = 1 层分 − 惩罚** 并重排，路线对象多带 `baseScore` / `counterPenalty` / `counterRiskTag` / `lethalRisk` / `aoeLoss` / `tradeLoss`。
- **权重与限幅**：`simCounterRisk` / `simAoeFear` 进 `weightStore`（各桶默认 1.0），并在 `weightLearner.clampWeights` 的 `GUARDED_KEYS` 里一起夹到 `[0.65×, 1.35×]`；它们不参与梯度（没有对应特征维），只受保护。`lethalRisk` 完全不进表。
- **透传**：`lineComparator` 的 `decorate` 带出 `counterRiskTag`，`describeLine` 在路线后追加 `（标签）`，`MAX_BLOCK_CHARS` 92 → 120 给标签留位（裁判 Prompt 仍有 520 字总闸）。7B 裁判因此能直接写「取舍：不选抢脸，因为下回合会被反杀」。
- **安全降级**：`opts.oppContext` 缺省时整条链路 0 惩罚、标签空串——老单测与 `replayAuditor` 行为不变。
- **踩到的坑**：
  - `turnSimulator` 已 18KB，2 层反推必须独立成模块；路线要带 `postBoard` 才能算，所以 `lineMetrics` 之外又补了存活随从明细（`aliveOf`）。
  - 反推必须排在**去重之后**的 Top-K 上，否则同一套牌换个顺序会重复扣分、把正确线压死。
  - AOE 折算系数初版 6 分/只时，铺满线仍能靠 1 层分优势赢；调到 8 分/只 + 打空 ×1.5 才真正翻盘（手感值，台账可查）。
  - 必杀线要在 `simulateOppCounter` 入口直接返回零，不能靠「对手血量为 0 所以算不出」这种隐式路径。
- **测试**：新增 48 节（反杀重罚翻盘架墙线 + 嘲讽抵扣 / 7 费群解预警压低铺满线且高警戒权重大于基础 / 必杀线 0 惩罚 / 标签透传对比块与裁判 Prompt 且守字数 / 缺省上下文 0 惩罚 / 两个折算系数限幅）。
- **验收**：`replay:test` 48 节全过；`smoke` PASS；`check:size` 196 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 让 2 层反推跑满所有路线 —— 候选 × 收尾策略本来就有 10 条，全跑一遍收益极低；Top-5 足够覆盖「贪脸 / 铺满 / 留牌」三类分歧。
  - 把 `lethalRisk` 也乘学习系数 —— 被反杀是硬输，不该因为「这版本偏进攻」就被学轻。
  - 直接读对手手牌真实内容 —— 日志里对手手牌是未知的，只能按「有牌 + 原型」估爆发，越界就是编数据。

### D82 跳费步骤不被吞 + 跳费机会成本 + 光环/Buff 窗口期断档（2026-12-13）

- **问题**：真机后手 1 费「幸运币 + 2 费优质随从」，教练只写「打出随从」不写硬币，玩家照着点根本打不出来；根因是 `planInputs` 把硬币当**费用来源**（`hasCoin` / `tempManaNames`）而不是一张牌，`playAdvisor.buildPlan` 只把 `useCoin` 当布尔标记，`plan.plays` 里没有硬币；`turnSimulator` 于是少 1 费，`fallbackSteps` 也只按 `plays` 渲染，整步被吞。
- **跳费显式化**：`buildPlan(plays, useCoin, tradeSteps, cardStats, tempManaName)` 在 `useCoin` 时把跳费牌 `unshift` 成 `plan.plays[0]`（`{name, cost:0, isTempMana:true}`）；`simulateFromTactical` 透传 `isTempMana`；`turnSettle.applyPlay` 命中跳费牌时 **真的 `state.mana += 1`** 再返回「跳费+1」，不再只扣 0 费。兜底步骤因此天然是 `01 打出 幸运币 → 02 打出 X`。
- **逐步行费硬校验**：`tempoDiscipline.validateManaSequence(plays, startMana)` 从当前法力起算，跳费牌先 +1、普通牌扣费；任何一步 `cost > mana` 返回 `over_budget`，费用缺失/非数字返回 `unknown_cost`。`turnSimulator` 在结算前对每条线跑一遍，非法线**整条跳过**（不再像以前那样由 `applyPlay` 静默跳过单步、留下半条假路线）。
- **未知费用**：`planInputs` 原本就 `cost === null` 直接 `continue`，本次把口径写死到校验器——手牌缺 `cost` 不入选、候选线缺 `cost` 判非法，绝不默认 0 费。
- **交币机会成本**：`coinOpportunityPenalty` 分三档——① 路线里出现跳费牌，但除加费牌与英雄技能外**没打出任何实质牌**（`激活→技能` / 纯空打加费牌）→ 铁律重罚 `COIN_WASTE_PENALTY=35`；② 换来站场随从或解场牌 → 免；③ 其余（交币只多打一张小牌）→ `COIN_OPPORTUNITY_PENALTY=11`。必杀线一律豁免。
- **「保留手牌空过」基线**：`simulateFromTactical` 发现计划里含跳费牌时，追加一条 `{hold:true, plays:[]}` 基线（`turnSimulator` 给空出牌路线算 0 分，但**不放进 `lines` 输出**）。这样「交激活只点技能」被 -35 扣成负分后必然输给「保留激活空过」，玩家看到的是空过而不是白交跳费。规划层本身也拒绝交币只点技能（`searchBestCombo.validCoinUse` 要求币后必须打出非技能牌）。
- **光环 / Buff 窗口期**：`auraWindowPenalty` 按「手牌能不能接上」判，不误伤纯跳费：
  - 牌名或牌面含「光环」：空场且手牌其余牌最低费 `minOtherCost > 当前法力 + 2` → `AURA_GAP_PENALTY=22`（开完接不上牌，窗口期白开）；场上有随从或本回合下了怪则免。
  - 依赖随从的 Buff（`使一个/所有随从获得…`、`+N/+N`，排除跳费/抽牌/发现/召唤）：空场且本回合不下怪 → `BUFF_NO_TARGET_PENALTY=25`。
- **接线**：`turnSimulator` 打分改为 `1 层分 − 保留 − 技能空过 − 交币 − 光环窗口`；为守住 20KB，把 `applyPlay` / `applyAttack` / `consumeHand` 整体拆进新模块 `turnSettle.js`（口径逐条不变）。
- **踩到的坑**：
  - `toPlanItem` 之前丢掉了 `type`，推演里「随从」根本不出场，`hasRealPayoff` 判不出站场；补 `type` 后硬币豁免才正确生效。
  - 测试夹具里硬币只有 `entityName` 没有 `name`，跳费识别失败；`isTempManaPlay` 补 `isCoinCard` 兜底，夹具也补 `name`。
  - 逐步行费一上线，39 节审计夹具（棋盘上的 `3/3` 没有 `cost`）与 45 节（8 费核心牌配 5 费法力）直接被判非法线——修夹具而不是放宽规则，同时给 `3/3` 一个合理费用以免被费用升序顶到首步。
- **测试**：新增 49 节（硬币显式 01/02 且随从真站场 / 光环断档重罚到负分且交币扣机会成本 / 有 2 费衔接不误伤 + Buff 空场重罚 / 逐步行费拦截超费与未知费用 / 缺省 cost 不进方案 / 交激活只点技能 -35 且保留空过胜出）。
- **验收**：`replay:test` 49 节全过；`smoke` PASS；`check:size` 199 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 在 `turnSimulator` 里给硬币「隐式 +1 费」而不进 `plays` —— 推演分数对了，但玩家看到的步骤仍然没有硬币，问题只是从分数搬到 UI。
  - 超费时只跳过该步保留其余 —— 那会产出「牌序看起来能打、实际打不出」的假路线，比不给建议更糟。
  - 光环一律重罚 —— 有随从站场或手牌能接上时开光环是对的，必须按窗口期判而不是按牌型判。
