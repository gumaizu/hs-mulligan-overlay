# 决策归档 14：D80 权重自学习飞轮 + 裁判模式 + 简单回合短路（2026-12-13）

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
