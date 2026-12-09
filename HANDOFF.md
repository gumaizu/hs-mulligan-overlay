# HANDOFF.md (2026-12-10)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（悬浮窗 + 双侧记牌窗）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload，双源选新。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **两个大文件的模块归属（2026-12-10 拆分，纯结构）**：`powerParser` 只剩行管线/实体表/块解析，选牌状态机在 `choiceParser.js`、tag 落库在 `tagApplier.js`、阶段与结算在 `gameLifecycle.js`、对外投影在 `parserViews.js`（方法装配回 `PowerLogParser` 原型）；`trackerEngine` 的实体归类/卡牌行/元信息分别在 `entityScan.js` / `cardRowBuilder.js` / `cardMeta.js`。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- 测试：`scripts/replay/index.js` 编排 `sections/01..15`。新用例写进对应分节，共用工具放 `helpers.js`，跨节状态走 `ctx`（`Object.assign`），不引入全局变量。
- 历史细节查 `docs/decisions-tracker.md`（D17–D25 正文 + D1–D16 红线速查）与 `docs/decisions-tracker-archive.md`（D1–D16 全文）、`git log`；本文只留**还在影响代码的东西**。

## 1. 近期核心改动

**贴牌条放大字号 + 面板去重 + 发现牌胜率（2026-12-10，D26–D28）**

- 字号：主行 11→17px、副行 10→13px、徽章 16px/800、费用 17px、标签 14px，每个槽位加深色半透明胶囊底框。**`MAX_STRIP_HEIGHT` 保持 80**：起手条的实际上限由「横幅下沿到卡顶」决定（1080p 71 DIP / 125% 51 / 150% 38），调高上限没有收益。
- **`COMPACT_STRIP_HEIGHT = 48`**：`maxHeight < 48` 时主进程在 payload 里带 `compact: true`，CSS 退回 11/10px 且去掉底框。150% 缩放下空隙只有 38 DIP，不降级会被窗口裁掉第二行。
- 面板去重（D26）：条正在显示起手（`slotStripKey` 非空 + `slotStripKind === "mulligan"`）时，展开面板隐藏**并清空** `#mulliganGrid`，换一行提示 +「显示卡片详情」按钮（本局内临时展开，离开选牌阶段复位）。判断依据是「条真的在显示」，不是配置开关。
- 发现牌胜率（D28）：站点 shard 自带 `发现牌胜率[]`（top-80，按发现次数降序），线上已部署，**数据层零改动**。条上第二行 `★ 发现 56% +2.2%`：`≥100` 出胜率、`≥300` 出增益。匹配前用 `normalizeCardId()` 双向剥 `CORE_`（表内 14/80 行同名不同 id）；查不到/样本不足显示灰字 `无统计`，不留白。
- **真机两局 6 张全空的根因已查明（别再当 bug 查）**：那 6 张是「任意职业法术」发现（冬泉雏龙 / 虫巢地图）里的 4 DH + 1 术士 + 1 圣骑士，本卡组表内跨职业只占 7.5%，而池子有 2349 张法术 → 掉出 top-80。根治只能站点侧扩表。

**体积债清理：`powerParser` / `trackerEngine` 拆模块（2026-12-10，纯结构、行为零变化）**

- `powerParser` 41,550 → 16,060 字节（已摘除豁免）：拆出 `choiceParser`（选牌状态机）/ `tagApplier`（tag 落库）/ `gameLifecycle`（阶段与结算）/ `parserViews`（对外投影）；`trackerEngine` 19,789 → 11,841：`entityScan` / `cardRowBuilder` / `cardMeta`（`formatProbPct` 仍从 `trackerEngine` 导出）。
- 装配方式：`installMethods()` 用 `defineProperty` 把方法装回原型，**`this` 仍是解析器实例、函数体逐字保留**，同名直接抛错；所以 `_handleTagChange` 只剩三路分发。等价自证：9 夹具 664 帧逐帧哈希一致。
- 坑：`cardRowBuilder` 的 `playedCards`（已出，扣明牌在手）与 `revealedCards`（全部已露面，只喂预测器）是两个口径，**别合并**。
- 坑：`cardRowBuilder` 一次遍历产出 `playedCards`（已出，扣掉明牌在手）与 `revealedCards`（全部已露面，只喂预测器）两个口径，**别合并**——合并会让原型匹配少算明牌在手。

**贴牌条：起手/发现的数据贴到卡牌正上方（2026-12-10，D24–D25）**

- 新增第四个窗口 `slotStrip`（`AGENTS.md:10` 的一次性特批，理由写在 D24）：`focusable:false` + `setIgnoreMouseEvents(true,{forward:true})` 常开，全程不吃鼠标、不抢焦点。
- 槽位比例**全是量出来的**：1920×1080 截图纯 Node 解 PNG，按卡牌绿边框做竖直边缘检测 → 后手 4 张 30.18/43.68/56.88/70.12%（卡宽 11.65%）、发现 3 张 29.38/49.56/69.69%（卡宽 14.58%）、先手 3 张 32.41/50.24/67.88%（卡宽 11.65%，2026-12-10 真机量取；原先推导的 36.69/50/63.31 偏窄 33%，已废）。
- 窗口矩形 = 首尾卡外沿，底边 = 卡顶上方 `CARD_GAP(6) + FRAME_OVERHANG(20)` DIP，高度上限 80 DIP。`FRAME_OVERHANG` 是给传说/任务/英雄的异形框留的——龙框比边框盒高出约 20px，不留就会压住龙框角。**主进程固定窗口高度、渲染层 `bottom:0` 底对齐**，不做量高度回传（会抖、会首帧空白）。
- 拿不到炉石窗口矩形（无 `GetWindowRect`，`options.txt` 是过期数据）→ 默认用 `screen.getPrimaryDisplay().bounds`，偏差用 `config.slotStripOffset {dx,dy}` 校准，只给平移不给 scale。
- 数据侧：起手条只放「徽章 + 增益 + 一行参考」（对位 > 留牌率 > 胜率，只取一条）；发现条只放「费用 + AOE 规格/类型标签 + 关键牌星标」，**不给推荐结论**。
- 起手时**不再自动展开主面板**：`slotStripEnabled` 且条上确实有内容（`resolveSlotStripData()` 非空）时保持迷你条——卡上方已经有留/换 + 增益了，顶部再展开一遍是重复信息；只有关掉贴牌条、或手动 `Alt+M`/点击才展开。
- 发现选牌此前在代码里完全不存在，这次从零补：`ChoiceType=GENERAL` + `CountMin=1 CountMax=1` + 收尾时正好 3 个带 `cardId` 的选项才出条；**`CountMax` 不能当选项数**（发现是 `CountMax=1` 却有 3 个选项）。日志按块追加会断在选项中间，所以 `flush()` 只在已攒够 3 个时才定稿。
- **发现块靠「下一条非 GameState 行」定稿**：块后面跟的全是 `ChoiceCardMgr.WaitThenShowChoices` / `PowerProcessor.EndCurrentTaskList` 这类行，下一条 GameState 行要等玩家点完（实测隔 16 秒）——只认 GameState 行等于永远不出条。`feedLine` 里任何非 GameState 行到达即 `_finalizePendingDiscover()`。

**奥秘辅助（2026-12-10，D17–D23）**

- 先扫了本机 6 份 `Power.log`（24 局）才动手，挖出两个隐藏 Bug：① `zone === "SECRET"` 把任务/支线也算成奥秘（2 个报成 4 个）；② 触发后的奥秘拿到真 `cardId` 再进 `GRAVEYARD`，落进普通「已出」分支，既污染列表又白扣牌库。
- 实测事实：对手挂奥秘时 `cardId` 是空的，只有 `CLASS` / `COST` / `TAG_LAST_KNOWN_COST_IN_HAND`；身份只在触发那一刻由 `SHOW_ENTITY` 揭出。
- `powerParser` 新增 `entity.isSecret` / `lastKnownCost` / `secretRevealed`，判据只写一处。`secretAdvisor.js` 负责整理与候选：`applySecretCandidates` **必须放在 `predictOpponent` 之后**（不先定原型就不知道收窄到哪套构筑）。
- 候选顺序：推测原型构筑里真带的 → 没有才退回该职业标准池。触发过的剔除；费用对不上时**放宽费用而不是清空**（空候选等于告诉玩家「不可能」）。「职业+费用」收不窄——同职业奥秘费用全一样（法 3 / 猎 2 / 贼 2 / 骑 1）。
- 界面 `#oppSecretBar`：`奥秘 3 爆炸符文 · 法术反制 · 复仇之像 +7`，最多 2 行挂着 + 1 行 `已触发 XXX`；手牌条的 `奥秘 N` 保留（D15 的锚点）；`syncHeight()` 加 `secretH`。
- 生成器 `scripts/gen-secret-spec.js`：`STANDARD_SETS` 显式写在生成器里（含 `CORE_HIDDEN`，靠卡组码反推会漏），`--review` 只核对不写盘。

**`logLocator` 补 Battle.net 默认装法（2026-12-10，D22）**

- 本机装在 `D:\Battle.net\Hearthstone`，原来 10 条硬编码路径一条都盖不到，全靠注册表兜住——而注册表是单点（本机沙箱直接拦 `reg.exe`，探测返回 `found=false`）。
- 现按盘符枚举 `{C..G}:\Battle.net\Hearthstone\Logs`（5 次 `statSync`），本机实测 `found=true, source=battle-net`；02 节 2B 锁死这 5 条候选。

**记牌器三态 / 关键牌概率 / 手牌趋势（2026-12-09，D1–D16）**

- 威胁区三态（在手 / 未露面 / 已出），`consumed`（离开牌库且不在手）与 `knownHand`（明牌在手）拆开算——不拆会把明牌在手的解牌当成已出、`remaining` 归零后整行消失。行数上限：活跃 ≤6 + 已出 ≤2 + `+N`。
- `oppDiscardCount` 只在 `cardId` 为空时计数（身份已知的牌能精确扣除，不需要保守措辞）。
- 关键牌行内标取整 `%`（`drawProb` 只写在 `title` 里等于不存在——锁定状态窗口鼠标穿透，tooltip 弹不出来）。手牌趋势只在「对手回合结束切回我方」那一帧采样，上限 5 条。
- 原型锁定：`confidence !== low` 时建立，换原型需新原型 `hits ≥ 3` 且高出 2；`phase !== IN_GAME` 清空。

**留手胜率 / 对位特化 / AOE 规格（2026-12-09，早期批次）**

- 细节只在 `git log` 与 D1–D16，三条仍在生效的规矩：留手胜率两侧各 ≥5 局才出数字；`resolveVerdict` 结论只由基准 + 显著性（n≥300 且 z≥3）决定，对位数据只作「对{职业}参考」提示；AOE 规格表覆盖改属性 / 链式 / 复制对撞三类非伤害群体。
- 唯一要记牢的：**手写牌名表不能当兜底证据**，一张牌有没有被覆盖必须查规格表本身。

## 2. 真实未闭环待办

- **贴牌条真机目视（放大后）**：条会不会压到「起始手牌 / 进行选择」横幅、`slotStripOffset` 需要多少补偿，还要一局真机确认。字号放大后另需看两件事：1080p 下 17px 是否够、125%/150% 缩放时 `compact` 档是否真的切过去了（窗口高度 51 / 40 DIP）。
- **发现牌胜率的覆盖上限（已知边界）**：`发现牌胜率` 是每套卡组 top-80 截断表，跨职业发现（「任意职业法术」）基本命中不到。要提升覆盖率只能站点侧把表做长或出全局表，本仓库无解；现在至少会显示 `无统计` 而不是留白。
- **奥秘候选区真机目视**：`奥秘 3 爆炸符文 · 法术反制 · 复仇之像 +7` 那行会不会截断、三行同现时右窗高度是否可接受，需要一局真带奥秘的对局（92px 明牌截断 / 行内 `%` / 趋势 `3→4→5` 已于 2026-12-10 真机确认）。
- **偏差模型 v3 的验收标准**：原「攒 5~10 局看留手胜率有无区分度」不可证伪（1/3 留手密度下 10 局只有 3 个留手局）。新标准：**累计 ≥20 局后偏差率仍为 0 → 判据过窄，扩类**（候选：该解没解 / 该铺没铺）；留手胜率只在两侧各 ≥5 局后才出数字。
- **C 档（威胁提示）仍押后**，等上面的样本观测有结论再评估要不要做——现在做等于把判断提前，没有证据支撑。
- **`boardRefresh` 被动观测**：`deviation-log.jsonl` 每条记录多这个字段，`null` = 不是在自己回合结束，`{used,manaFrom,manaTo,changed}` = 确实用了最终盘面。攒几局看 `changed: true` 出现几次，就知道那个 bug 本来会误伤多少回，**不要为了验它专门凑局面**。
- 5 秒本地数据轮询 + 状态栏「本地 xx-xx」未真机验证。
- 3 局全输 + 0 偏差说明这四类判据解释不了输法（抓不到曲线、节奏、留牌）。**这是设计边界，不是 bug，别再去「修」它。**
- **体积债已清（2026-12-10）**：`powerParser` 16.1KB、`trackerEngine` 11.8KB，新增 7 个模块均 <6KB；豁免名单只剩 `main.js` / `app.js` / `tacticalEngine.js` / `deviationTracker.js` / `styles.css`。

## 3. 关键坑点 / 红线

- **两层证据的权重不能给反**：对位特化样本 140~300 场（标准误 ±8pp），基准样本 1000~2000 场。小样本可以「提示」，不能「改判」。
- **节流推送 + 立刻结束 = 最后一帧丢失**：凡「对局结束才用得上」的盘面数值，必须由结束事件自己带上（`endGame({finalBoard})`），不能依赖上一次 100ms 推送。任务法每次赢都走这条路。
- **对手挂奥秘时日志不泄露 `cardId`**：只能给候选，不能当结论写。
- **`zone === "SECRET"` 不等于奥秘**：任务/支线同样占这个区，唯一可靠判据是 `tag=SECRET value=1`。
- **贴牌条任何时候都不能吃鼠标**：`focusable:false` 与 `setIgnoreMouseEvents(true)` 是硬要求，`showSlotStrip` 每次显示都重申一遍穿透——重建窗口或系统策略变更后漏了这行，等于让玩家点不了牌。
- **`ChoiceType` 只有 `GENERAL` 和 `MULLIGAN` 两种取值**，没有 `GENERIC`。写错枚举名不会报错，只是永远匹配不上——本机 36 次 `GENERAL`、0 次 `GENERIC`，曾因此一次都没出过发现条。
- **发现选牌不能用 `CountMax` 当选项数**：`CountMax=1` 却有 3 个选项，按 `CountMax` 收尾会在第 1 个选项就定稿。收尾条件只有「块结束」和「已攒够 3 个」。
- **发现块后面没有 GameState 行**：`WaitThenShowChoices` / `EndCurrentTaskList` 之后要等玩家点完才有下一条 GameState（实测 16 秒）。任何「等下一条 GameState 再定稿」的写法都等于永不显示，必须靠非 GameState 行触发定稿。
- **贴牌条槽位张数对不上就不贴**：坐标是量出来的固定位置，`layoutFor` 返回 `null` 时必须收起，别按错的槽位贴一列。
- **触发后的奥秘会拿到真 `cardId` 再进 `GRAVEYARD`**，不特判就会污染「已出」并白扣牌库。
- **`dbf-map` 的 `isDamage` 不能判 AOE**：火球术、寒冰箭、炎爆术同样为真。只有卡牌文本能分出单体/群体——「随机对一个」是单体，「使你的所有随从变形」是自增益，这两条判错会在牌桌上给错提醒。**迷乱（攻防互换）按设计不进表**，它不是清除，进表只会加噪音。
- **AOE 文本规则的五类措辞，缺一类就漏一整批牌**：`对所有…`、`消灭…所有…随从`（绝命乱斗是「消灭除了该随从外的所有其他随从」）、`随机分配到所有…`、`随机对两个…`、`将所有随从移回/变形`、`使每个随从随机攻击`。改规则后务必跑 `--review` 逐条核对，别只看条数。
- **生成物依赖兄弟仓库 `.preview/cards.latest.json`**（临时目录，可能被清理）：生成物已提交，运行时零依赖；重生成前先确认源文件在。
- **应用运行中会整体重写 `deviation-log.jsonl`**（`endGame` 用内存 records 覆盖），手动迁移数据前必须先退出应用。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存，否则测的是旧逻辑。
- 召唤失调是硬前置：当回合打出、无冲锋/突袭的随从不能攻击，`eligibleAttackers=0` 时豁免一切攻击类判定。
- `availableMana` 是「剩余法力」不是「总法力」；`dbf_map.cache` 的 `cost` 不可信（多张显示 0）。
- 日志 `tag=DEATHRATTLE` 不可靠；`CS2_017o` 是附魔不是随从。`missed`/`off_plan` 只作参考，不计偏差。
- **严禁**写兄弟仓库 `hearthstone-firestone-scraper`；`src/core/` 禁引 Electron 依赖。
- 本机 smoke 需 `env -u ELECTRON_RUN_AS_NODE npm run smoke`（否则 `electron .` 退化为纯 Node，报 `app.setPath` undefined）。
- **`HANDOFF.md` 自身受 20KB 钩子管**，加内容前先删旧的。

## 4. 测试状态

- `npm run replay:test`：退出码 **0**，20 条 `[PASS]`，第 1~15 节全过。
- `npm run smoke`：退出码 **0**，含 `Secret candidates (...) -> triggered (已触发爆炸符文)`、`MULLIGAN panel stayed mini + strip 4 slots (panel deduped: 0 cards, hint=true, override -> 4 cards)`（起手不再自动展开；手动展开时面板去重，点「显示卡片详情」才回到 4 张）、`Discover strip (3 slots @ 1054x80)`（窗口位置 + DOM 槽位数 + `发现 56% / +2.2% / 49%` 与未命中显示 `无统计` + 选完自动收起）。
- 真实 `userData` 未被测试污染：`match-history.json` 15 局（7 胜 8 负）；`deviation-log.jsonl` schema 2 共 7 条（0 偏差）。
- **`boardRefresh` 在真实数据里一条都没有**：那 7 局是旧进程写的，重启后新局才带，别当 bug 查。
- **赛制钉死标准**（D23）：`dataClient` 没有模式字段，狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归（20 条 PASS）；`npm run replay:stream` 实时流模拟
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带这个前缀）
- `npm run check:size` 体积钩子全量检查（提交时自动跑暂存区）
- `node scripts/gen-aoe-spec.js --review` / `node scripts/gen-secret-spec.js --review` 规格表核对，只打印不写盘

## 6. 历史批次索引（细节在 `git log` + D1–D25，此处只留一句话）

| 批次 | 一句话 | 决策 |
|---|---|---|
| A | 本地数据源真实分支验证（本地新/旧/损坏/远端失败/mtime 签名） | — |
| B | 留手胜率加样本门槛（两侧各 ≥5 局才出数） | §2 |
| C | AOE 规格表生成器落地（文本规则，拒绝生成空表） | — |
| D | 修「赢在自己回合」时最后一回合用过期盘面（`endGame({finalBoard})`） | — |
| E | 收回「对位特化」改判权（只作提示） | §3 |
| F | AOE 三类缺口补全（改属性 / 链式 / 复制对撞），迷乱明确排除 | D-早期 |
| G | 记牌器三态（`consumed` 与 `knownHand` 拆开）+ 原型锁定 | D1–D11 |
| H | 关键牌行内概率 + 手牌趋势 + 奥秘只计数 | D12–D16 |
| I | 测试夹具拆成 `scripts/replay/`（零断言改动，436 次 assert 不变） | — |
| J | 奥秘辅助：候选集 + 触发隔离 + 修两个隐藏 Bug | D17–D23 |
| K | `logLocator` 补 Battle.net 默认装法 | D22 |
| L | 贴牌条：起手/发现按槽位贴到卡牌正上方（含从零补发现解析）。真机后修三处：`GENERAL` 枚举 + 非 GameState 行定稿、起手不自动展开、先手 3 张实测 + `FRAME_OVERHANG` 避龙框 | D24–D25 |
| M | 体积债清理：`powerParser` / `trackerEngine` 拆成 7 个模块（原型装配 + 664 帧等价自证），`powerParser` 摘除豁免 | — |
| N | 贴牌条可读性：字号 17/13 + 胶囊底框 + `compact` 降级；面板去重；发现牌胜率接入（`≥100` 胜率 / `≥300` 增益） | D26–D28 |
