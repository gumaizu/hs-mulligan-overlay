# HANDOFF.md (2026-12-09 20:10)

## 1. 本轮完成

**A. 本地数据源：真实分支已验证（不必再等兄弟仓库抓取）**
- 把兄弟仓库真实的 1.6MB `mulligan_data.js` 复制到临时目录、只改 `数据更新时间`，跑了五个方向：本地新→选本地（70 套 / 34 原型全部预载 / `getDeckFull` **零分片请求** / `先后手留牌` 明细在）、本地旧→选云端、本地损坏→静默降级、远端整体失败→回退本地、mtime+size 签名随写入变化。
- 修 `dataClient.localError` 误报：文件在但解析失败报 `local_payload_invalid`，只有目录里真没文件才报 `local_payload_not_found`（新增 `_localErrorCode()`）。
- 未验项见 §2。

**B. 留手胜率加样本门槛**
- 真实数据：3 局 / 21 个可评估回合 / 0 偏差，报表跑出「留手 0% / 不留手 0%」——3 局全输，两侧都是 0，**这不是结论，是噪声**。
- `deviationTracker.getReport().heldMana` 增 `gamesWithoutHold` / `minGamesPerSide`(5) / `sampleSufficient`；`renderer/app.js` 在样本不足时不出百分比，显示 `—` 与「样本不足 1/5 · 2/5 局」。
- 验收标准已换，见 §2 第一条。

**C. AOE 规格（只喂对手解牌提醒）**
- 新增 `scripts/gen-aoe-spec.js`：读兄弟仓库 `.preview/cards.latest.json`（8342 张，带中文 `text`），按文本规则分类，产出 `src/core/aoeSpec.js`。源文件缺失或分类结果为空时**报错退出，拒绝生成空表**；`--review` 只打印清单不写文件。
- 新增 `src/core/aoeSpec.js`（生成物，444 条，35KB）：定长元组 `[名称, 费用, 范围, 类型, 伤害, 段数, 触发]` + `getAoeSpec` / `isAoeCard` / `describeAoe`。
- `opponentPredictor.scoreKeyThreat` 改为**规格表优先**，手写 `KEY_CARD_NAMES` / `KEY_CARD_KEYWORDS_RE` 降级为兜底；关键牌多带 `aoe` / `aoeLabel`。
- `renderer/tracker.js` + `tracker.css`：群体解牌多一个琥珀色标签「群体 5伤 / 全场 消灭 / 随机群 2伤×5」，不新增窗口。
- 测试：replay 第 6 节新增 6B2（真实 cardId：烈焰风暴带标签、绝命乱斗全场消灭、火球术不得带标签）；新增第 12 节（10 类命中 + 4 类单体排除 + 版本变体覆盖 + 6 条规则反例）。

**D. 修「赢在自己回合」时最后一回合用过期盘面**
- 真实对局（任务法 seed:1936374491，12 回合胜）暴露：T12 记成「12 法力剩 11」，日志里实际是 `RESOURCES_USED` 1 → 5，剩 7。
- 根因：盘面推送是 100ms 节流，最后一次法力变化（17:16:48.050）比 `game:end`（17:16:48.109）只早 59ms，那次推送没赶上；而赢在自己回合又没有「对手回合开始」那一跳来关回合，`endGame` 只能用上一次的旧盘面。
- 改法：`endGame(meta)` 接受 `finalBoard`，`_closeOpenTurn` 优先用它；`main.js` 传 `state.parser.getBoardState()`（对局结束时 `active=false`，但数值仍是最终值，实测 `availableMana=7`）。
- 测试：replay 第 10 节新增用例（12 费花到剩 7、旧盘面剩 11 → 必须记 7）。

**E. 收回「对位特化」的改判权（只作提示）**
- 样本证据：`时间之沙` 基准 +0.26（n=1091）被判成「必换」，靠的是对位行 −3.62（**n=147**）；`炫晶小熊` 基准 +1.43，对恶魔瞎判必换（n=204）、对潜行者判强留（n=219）——同一张牌两个方向相反的结论，都来自一百多场的对位数据。
- 改法：`resolveVerdict` 去掉 `oppOverride` 分支，结论只由基准 + 显著性（n≥300 且 z≥3）决定；`oppOverride` 保留并标 `advisory: true`，标签改成「对{职业}参考：留/换」。
- `contrarian` 同步简化：只看结论是否为「换/必换」且留牌率 ≥70。
- 测试：第 3 节两处断言改为「结论跟基准走、对位只作提示」（BE_572 基准 −0.85 → 酌情；BE_561 基准 +2.18 且显著 → 强留）。README 同步。

**F. AOE 三类缺口已补（2026-12-09）**
- 起因：交接时把这三类记成「仍由手写牌名表兜底」，实测只有**多米诺效应**成立——`KEY_CARD_NAMES` 里写的是「灵魂镜」（少一个「之」），`Set.has` 匹配不上；迷乱（2 费）`isDamage` 为假、费用不够，什么都没判；萎缩射线只判成「法术 55」。
- 新增三条文本规则（`scripts/gen-aoe-spec.js`）：
  - `massStatOne`：`将所有…随从的(生命值|攻击力)…变为1` —— 11 张（生而平等 / 萎缩射线 / 维拉努斯 / 正义圣契 / 倦怠光波 / 暮光时空撕裂者 / 克罗格）。`变为1(?!\d)` 的否定前瞻挡掉「守日者塔林姆」的「变为3」（那是增益）。
  - `massChain`：`向左侧或右侧重复此效果` —— 1 张（多米诺效应）。新 scope `chain`，报「链式 变量」而不是「全场 2伤」：它只沿一条链扩散、伤害还递增（2→3→4）。
  - `massCopyFight`：`召唤所有敌方随从的复制` —— 1 张（灵魂之镜）。kind `copy`，scope `enemy_minions`，标签「群体 复制对撞」。
- **迷乱明确不进表**：攻防互换不是清除，不改变我方随从的存活结论，进表只会在「对手还剩几张清场」里加噪音。已作为反例写进 12H。
- 词表只加 `chain`（scope）与 `stat` / `copy`（kind）三个值；界面只消费 `aoeLabel` 字符串（`renderer/tracker.js:83`），renderer 零改动。
- `rankOf` 改成 `KIND_RANK` 表：damage 3 > destroy 2 > copy 1 = variable 1 > stat 0。改属性排最后，「巴罗夫领主」（生命值变为1 + 对所有随从1伤）才不会被 stat 压掉，仍报「全场 1伤」。
- 生成物 444 → **456** 条（净增 12，逐条核对过，没有别的卡混进来）。
- 测试：第 12 节新增 12G（5 张牌的范围/类型/标签）、12H（6 张反例：迷乱 / 引力翻转 / 化学怪人 / 反射工程师 / 混乱套牌 / 守日者塔林姆）、12I（巴罗夫领主威胁大的分句胜出）。
- 顺手修 `KEY_CARD_NAMES` 里「灵魂镜」→「灵魂之镜」的笔误（规格表已优先命中，这行只作兜底）。

**G. 记牌器：在手 / 未露面 / 已出 三态（2026-12-09 晚）**
- 决策过程与所有被否选项在 `docs/decisions-tracker.md`（D1–D11）。核心取舍：**不做 20 行全景牌库**，只把「防解牌」从"还剩几张"升级成"在他手上还是在牌库里"。
- 修了一个既有语义 bug：`remaining = initCount − 所有离开牌库的牌`（含明牌在手），导致**明牌在手的解牌被当成已出、remaining 归 0 后整行消失**。现在拆成 `consumed`（PLAY/GRAVEYARD/REMOVED）与 `knownHand`（HAND 且 cardId 已知），匹配原型时两者都算证据，显示时分开。
- `powerParser` 新增 `oppDiscardCount`：对手 `HAND→GRAVEYARD` / `DECK→GRAVEYARD` 且 **cardId 为空**时才计数（身份已知的牌能被精确扣除，不需要保守措辞）。不触发 `card:played`。
- `opponentPredictor` 输出 `state`（inHand/unseen/played）、`left`、`consumed`、`inHand`、`best.upperBound`、`best.lowConfidence`、`lockNext`、`hiddenCount`；排序改为「在手 → 未露面 → 已出」，同组按费用升序。
- 原型锁定（D10）：`confidence !== low` 时建立锁定；换原型需新原型 `hits ≥ 3` 且至少高 2。锁定状态存在 `TrackerEngine.lockedArchetype`，`phase !== IN_GAME` 时清空。
- 界面：预测条改「推测 · 按{原型}构筑」+ 汇总行 `未露面 X 张 = 手 Y · 库 Z`（爆牌时追加 `· 已弃/爆 N`）；威胁区三态标签；已出牌列表默认折叠成一行计数条；明牌 pill 直接显示牌名（限宽 92px 截断）。
- 行数上限：活跃 ≤6 + 已出 ≤2 + `+N`。
- 测试：第 5 节新增 5F（弃牌计数，含"身份已知不计数"反例）；第 6 节 6D 改为「归零沉底」；新增 6F（三态 / 上限降级 / 低置信 / 原型锁定）、6G（未露面池 / 衍生牌不扣减）；smoke 增 `listCollapsed` + `playedBarVisible` 断言。

**H. 第二阶段：关键牌概率 + 手牌趋势 + 奥秘屏蔽（2026-12-09 晚）**
- 决策见 `docs/decisions-tracker.md` D12–D16。
- **关键牌概率**：`opponentPredictor` 导出 `isKeyThreatCard({cardId,name})`（`aoeSpec` 命中 或 解牌名单命中），`scoreKeyThreat` 改为调用它，规矩仍只有一处。`TrackerEngine.setFocusCards()` 吃 `config.json` 的 `focusCards`（按中文牌名，空数组只用现成规则）。玩家牌行多 `isKey` / `probPct`（取整，`<1` 表示不足 1%，0 不显示）。
- **为什么必须显示**：`drawProb` 原来只写在 `title` 里，而锁定状态窗口是鼠标穿透的，tooltip 弹不出来——那个数在实际对局中等于不存在。
- **手牌趋势**：`TrackerEngine._handSeries`，只在「当前玩家从对手切回我方」那一帧采样（`displayTurn` 每半回合就变，按它采样会把序列切碎），上限 5 条，`phase !== IN_GAME` 清空。
- **奥秘屏蔽**：`controller === oppId && zone === "SECRET"` 的实体直接 `continue`——不进 `oppRevealedMap`，所以既不算「已出」也不当匹配证据；只累加 `secretCount`，界面显示一个灰字 `奥秘 N`。本地玩家的 `SECRET`（支线任务）不受影响。**（判据已被 §1J 换成 `entity.isSecret`：`zone === "SECRET"` 会把任务/支线也算进去。）**
- 测试：第 5 节新增 5G（T1–T7）；smoke 增 `probCount` / `probText` 格式断言。
- **当时未做、现已补上**：见 §1J。

**I. 测试夹具拆分（2026-12-09 晚，纯搬移）**
- `scripts/replay.js`（141.5 KB，长期挂在 `check-file-size` 豁免名单里）拆成 `scripts/replay/`：`index.js`（编排 + `--stream`）、`helpers.js`（夹具数据/路径/`runParserFixture`/`encodeSyntheticDeck`）、`sections/` 下 15 个分节文件。第 6/8/10 节各超 20 KB，再切一刀（`06a`/`06b`、`08a`/`08b`、`10a`/`10b`），最大单文件 18.8 KB。
- **跨节状态走 `ctx`**：只有 7 个变量跨节（`firstStart`/`coinStart`/`realStarts`、`offlineCardIdx`、`deckToUse`、`liveEval`、`makeHero`/`makeMinion`、`oppCardIdx`/`oppDbfIdx`/`oppCandidateDecks`、`devTmpDir` 等），由各分节 `Object.assign(ctx, {...})` 传出，不引入全局变量。
- **零断言改动**：拆分前后 `assert.` 出现次数 436→436，`[PASS]` 16→16，测试输出 `diff` 完全一致。
- 入口改为 `scripts/replay/index.js`，`npm run replay:test` / `replay` / `replay:stream` 三条命令同步更新；`scripts/replay.js` 已从 `check-file-size` 的 `LEGACY_OVERSIZE` 名单移除。
- 新增用例请写进对应 `sections/NN-*.js`；跨节共用的工具函数放 `helpers.js`。

**J. 奥秘辅助：从「只计数」到「给候选」（2026-12-10）**
- 决策见 `docs/decisions-tracker.md` D17–D23。**先扫了本机 6 份 `Power.log`（24 局 / ~55MB）才动手**，这一步挖出两个隐藏 Bug，比功能本身值钱：① 旧的 `zone === "SECRET"` 把任务/支线也算成奥秘（2 个报成 4 个）；② 触发后的奥秘拿到真 `cardId` 再进 `GRAVEYARD`，落进普通「已出」分支，既污染列表又白扣牌库。
- **实测事实**：对手挂奥秘时 `cardId` 是空的，只有 `CLASS` / `COST` / `TAG_LAST_KNOWN_COST_IN_HAND`；身份只在触发那一刻由 `SHOW_ENTITY` 揭出；任务/支线也占 `SECRET` 区，唯一可靠判据是 `tag=SECRET value=1`。
- **解析器**：新增 `entity.isSecret` / `lastKnownCost` / `secretRevealed`，规矩只写一处。**`secretAdvisor.js`**：`collectSecrets` 整理快照，`applySecretCandidates` 填候选——必须放在 `predictOpponent` **之后**（不先定原型就不知道该收窄到哪套构筑）。
- **候选顺序**：先看推测原型那套构筑里真带的奥秘 → 没有才退回该职业标准池（`secretSpec.js`，118 张印刷 → 31 张标准）。触发过的剔除；费用对不上时**放宽费用而不是清空**（空候选等于告诉玩家「不可能」）。「职业 + 费用」收不窄——同职业奥秘费用全一样（法师 3 / 猎人 2 / 潜行者 2 / 圣骑士 1）。
- **界面**：`#oppSecretBar` 一行一个 `奥秘 3 爆炸符文 · 法术反制 · 复仇之像 +7`，最多 2 行挂着 + 1 行 `已触发 XXX`；手牌条的 `奥秘 N` 保留（D15 的锚点）；`syncHeight()` 加 `secretH`。
- **生成器** `scripts/gen-secret-spec.js`：判据 `collectible && SPELL && mechanics 含 SECRET`；`STANDARD_SETS` 显式写在生成器里（含 `CORE_HIDDEN`，靠卡组码反推会漏）；`--review` 只核对不写盘。
- 测试：第 13 节（生成器判据 + 双印刷 + 四职业池 + 候选集 6 分支）；smoke 新增挂奥秘→候选行、触发→`已触发` 两段 DOM 断言。

**K. `logLocator` 补 Battle.net 默认装法（2026-12-10）**
- 本机装在 `D:\Battle.net\Hearthstone`，原来 10 条硬编码路径一条都盖不到，全靠注册表兜住——而注册表查询是单点（本机沙箱直接拦 `reg.exe`，整条链路就断了，探测返回 `found=false`）。
- 改法：`COMMON_INSTALL_DIRS` 之外按盘符枚举 `{C..G}:\Battle.net\Hearthstone\Logs`（5 次 `statSync`）。改完本机实测 `found=true, source=battle-net`。用例在 02 节 2B，断言候选里确实含这 5 条（删掉枚举那步就会红）。

## 2. 未完成 / 待验证
- **偏差模型 v3 的验收标准已改**。原「攒 5~10 局看留手胜率有无区分度」不可证伪：按 1/3 局的留手密度，10 局只有 3 个留手局，胜率差在抛硬币范围内。新标准：**累计 ≥20 局后偏差率仍为 0 → 判据过窄，扩类（候选：该解没解 / 该铺没铺）**；留手胜率只在两侧各 ≥5 局后才出数字。
- 3 局全输 + 0 偏差说明这四类判据解释不了输法（抓不到曲线、节奏、留牌）。这是设计边界，不是 bug，别再去"修"它。
- 5 秒本地数据轮询 + 状态栏「本地 xx-xx」未真机验证。
- **E 的改动未过真实对局**：需要重启应用后看一眼留牌建议——结论徽章应只跟基准走，旁边多一行「对{职业}参考：留/换」的小字。
- **D 的修复未过真实对局，而且触发条件比"赢一局"苛刻得多**：必须「在自己回合结束对局」**且**该回合结束时剩余法力 ≥ 总法力一半且 ≥3——否则连留手回合都不会产生，修复路径没有任何可观测结果。逻辑本身已被 replay 用例锁死（12 费花到剩 7、旧盘面剩 11 → 必须记 7），剩下只是端到端确认。**不要为了验它专门去凑局面。**
- **D 的被动观测已就位**：`deviation-log.jsonl` 每条记录多一个 `boardRefresh` 字段——`null` 表示这局不是在自己回合结束；`{ used, manaFrom, manaTo, changed }` 表示关回合时确实用了最终盘面，并给出旧/新剩余法力。攒几局看 `changed: true` 出现几次，就知道这个 bug 本来会误伤多少回，不需要凑条件。
- AOE 规则已知缺口（2026-12-09 已补，见 §1F）：多米诺效应、灵魂之镜、萎缩射线已进表；**迷乱按设计不进表**（不是清除牌，判进来只会加噪音）。另外「多米诺效应只在牌名表里、灵魂之镜根本没兜住」这件事说明：**手写牌名表不能当作兜底证据**，一张牌有没有被覆盖，必须查规格表本身。

## 3. 关键坑点
- **两层证据的权重不能给反**。对位特化的样本通常 140~300 场，标准误 ±8pp 量级；基准样本 1000~2000 场。小样本可以「提示」，不能「改判」。任何新增的数据层都要先问：它有多少样本、够不够推翻上一层。
- **节流推送 + 立刻结束 = 最后一帧丢失**。凡是"对局结束才用得上"的盘面数值，必须由结束事件自己带上（`endGame({finalBoard})`），不能依赖上一次 100ms 推送。任务法尤其容易踩：它靠时空扭曲在自己回合结束战斗，每次赢都走这条路。
- **`dbf-map` 的 `isDamage` 不能用来判 AOE**：火球术、寒冰箭、炎爆术同样是 `true`。只有卡牌文本能分出单体 / 群体。
- **对手挂奥秘时日志不泄露 `cardId`**：只有 `CLASS` / `COST` / `TAG_LAST_KNOWN_COST_IN_HAND`，身份要等触发时的 `SHOW_ENTITY`。任何「奥秘是什么」的结论都只能是**候选**，不能当结论写。
- **`zone === "SECRET"` 不等于奥秘**：任务 / 支线同样占 SECRET 区，唯一可靠判据是 `tag=SECRET value=1`。这是旧代码把 2 个奥秘数成 4 个的原因。
- **触发后的奥秘会拿到真 `cardId` 再进 `GRAVEYARD`**，不特判就会落进普通「已出」分支，既污染列表又白扣牌库。
- **AOE 生成器依赖兄弟仓库 `.preview/cards.latest.json`**：那是临时目录，可能被清理。生成物已提交进本仓库，运行时零依赖；重生成前先确认源文件在。
- 文本规则的五类措辞缺一类就漏一整批牌：`对所有…`、`消灭…所有…随从`（绝命乱斗是「消灭除了该随从外的所有其他随从」）、`随机分配到所有…`、`随机对两个…`、`将所有随从移回/变形`、`使每个随从随机攻击`。
- 「随机对一个」是单体不是 AOE；「使你的所有随从变形」是自增益不是威胁。这两条判错会在牌桌上给错提醒。
- **应用运行中会整体重写 `deviation-log.jsonl`**（`endGame` 用内存 records 覆盖）。手动迁移数据前必须先退出应用。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存，否则测的是旧逻辑。
- 召唤失调是硬前置：当回合打出、无冲锋/突袭的随从不能攻击，`eligibleAttackers=0` 时豁免一切攻击类判定。
- `availableMana` 是"剩余法力"不是"总法力"；`dbf_map.cache` 的 `cost` 不可信（多张显示 0）。
- 日志 `tag=DEATHRATTLE` 不可靠；`CS2_017o` 是附魔不是随从。`missed`/`off_plan` 只作参考，不计偏差。
- 严禁写兄弟仓库 `hearthstone-firestone-scraper`；`src/core/` 禁引 Electron 依赖。
- 本机 smoke 需 `env -u ELECTRON_RUN_AS_NODE npm run smoke`（否则 `electron .` 退化为纯 Node，报 `app.setPath` undefined）。

## 4. 测试状态（全通过）
- `npm run replay:test`：退出码 **0**，18 条 `[PASS]`，第 1~13 节全过（入口已改为 `scripts/replay/index.js`；拆分前后测试输出逐字节一致）。
- `npm run smoke`：退出码 **0**，自动 `app.exit(0)`，输出 `[SMOKE] PASS ... Secret candidates (爆炸符文 · 法术反制 · 复仇之像 +7) -> triggered (已触发爆炸符文) ... Deviation review OK`。本机必须 `env -u ELECTRON_RUN_AS_NODE`。
- 真实 `userData` 未被测试污染：`match-history.json` 15 局（7 胜 8 负）；`deviation-log.jsonl` schema 2 共 7 条（0 偏差）。
- **`boardRefresh` 在真实数据里一条都没有**：代码有（`deviationTracker.js:194` 写 / `:459` 输出），但那 7 局是没重启应用时旧进程写的。重启后新局才会带上，别把它当 bug 查。
- **记牌器排版已过真机目视（2026-12-10）**：92px 明牌截断、我方关键牌行内 `%`、对手手牌趋势 `3→4→5` 三项在 256px 右窗上均正常。smoke 仍只断言 DOM 结构，真机这层靠人眼——**改 `tracker.css` 的行高/宽度要重看一次**。
- **只剩奥秘候选区没过真机目视**：`奥秘 3 爆炸符文 · 法术反制 · 复仇之像 +7` 那行会不会截断、三行同现时右窗高度是否可接受，需要一局真带奥秘的对局看一眼。
- **赛制钉死标准**（D23）：`dataClient` 没有模式字段，狂野对局会看到标准候选，属已知偏差。
