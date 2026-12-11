决策台账归档 9：D58–D62 明细（2026-12-11 ~ 12-12）

> 承接 [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。该卷已到 14.3KB，D58 全文迁入后会破 18KB，按规矩新开本卷。D62 于 D64 收尾时从主卷迁入（迁入后 17,493B < 18KB，未新开卷）。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D58 卡牌文本三源与清洗：让衍生牌拿得到效果、让官方文本压过旧 payload（2026-12-11）

- **问题**：D57 修好喂料后，真机仍会把「皎洁月光」当保命牌。查下去是**数据源**的两个洞。
- **洞一 · 只读 collectible**：`cards.latest.json` 是 `cards.collectible.json` 的副本（8,342 张），而「皎洁月光」是 `TLC_100t12/t22/t32` 三张**非 collectible 衍生牌**（0 费法术，set `THE_LOST_CITY`，效果「你的下一个法术拥有法术伤害+1/+2/+4」），根本不在里面。查不到就标 `[效果未知]`，模型于是自由发挥。全量 `cards.json`（36,803 张）里才有它。
- **洞二 · 旧 payload 压过官方**：`card_texts.js`（627 张，12-01 抓的）被当主源，`.preview` 只补缺，官方已改写的 105 张卡仍用旧文本；旧 payload 还自带 `&` 软换行与 `~GAMEPLAY ASPROXY <SET> <ID>` 内部占位——实测 97 条 `&` / 3 条 `~GAMEPLAY` 真的进了索引。
- **修法一 · 三源优先级**：`cardTextIndex` 改为 `cards.all.json`（官方全量）→ `cards.latest.json`（collectible，老仓库回退）→ `card_texts.js`（只补前两源都缺的）。数据文件用 `curl` 直接下载覆盖，**不改爬虫代码、不提交爬虫仓库**。
- **修法二 · 印刷值仍只取 collectible**：`baseStats` 是给「5/6(原3/4)」差量用的。全量在时用 `collectible === true` 从同一份 rows 里筛（实测与 `cards.collectible.json` 逐 id 相同，8,342 = 8,342，差 0 条），省掉 3.47MB 二次解析；筛不出来才回退读 `cards.latest.json`。36,803 条全建一遍既慢，又会用衍生牌数值顶掉真卡。
- **修法三 · 清洗**：`stripCardText` 补 `&`（直接删，中文不需要空格）与 `~GAMEPLAY\b[\sA-Za-z0-9_-]*`（只删这段 ASCII 尾巴，`造成1~2点伤害` 这种区间不受影响）。顺带去掉末尾一次冗余的 `\s+` 归一——`stripCardText` 已经归一过，再走 `trimEllipsis` 是白跑。
- **结果**：索引 6,652 → **30,695**（旧键一个没丢）；清洗后残留 `&` / `~GAMEPLAY` 均为 **0**；文本真正变了的只有 **17** 张——`&` 一清，另外 95 张就和官方一致了。`EDR_001` 从错的「战吼：随机获取一张梦境牌」变成「战吼：随机将2张法师法术牌置入你的手牌」；`JAIL_504t` / `BE_013t3` 旧文本里拼接重复的变体（「…造成5点伤害。0…造成20点伤害」）也没了。皎洁月光三张全部命中真实效果。
- **代价**：启动 91ms → **~195ms**（10.27MB `JSON.parse` 占 130ms，31,617 条清洗 ~60ms），这一段在窗口创建前同步跑。要再降只有两条路：挪到窗口之后异步加载，或按 mtime 缓存一份瘦索引到 userData——都会引入新的失效/竞态面，本轮不做，先记账。
- **测试第 `31` 节（9.1KB）**：`&` / `~GAMEPLAY` 清洗且 `1~2点伤害` 不误伤、全量压子集压旧 payload、缺 all 回退 latest、官方两源全缺才用旧 payload、全量表按 `collectible` 筛印刷值、皎洁月光三张命中真实效果且手牌行不再标未知（空索引反向对照仍标未知）。
- **被否**：
  - 把 `cards.json` 改名覆盖 `cards.latest.json` —— 兄弟仓库的 `/discover` 与卡牌弹窗按 8,342 张的 collectible 结构消费，换全量表会把它们喂进一堆衍生牌；新增 `cards.all.json` 才互不影响。
  - 全量当唯一源、删掉 collectible 分支 —— 老仓库没有 `cards.all.json`，删了就退化成空索引。
  - 印刷值也从全量表建 —— 36,803 个对象常驻，且衍生牌数值可能顶掉真卡（拼装组件的印刷值不是它自己的）。
  - `&` 换成空格 —— 中文里会变成「亡语： 召唤」，多一个空格既难看又占 Prompt 预算。
  - 用 `~[^。]*` 整段删 `~` 之后的内容 —— 会把「造成1~2点伤害」这类区间砍掉半句。
  - 加磁盘瘦索引缓存（mtime 校验）—— 能让稳态启动回到 30ms，但要处理失效、半写、userData 清理三件事，收益只有 100ms，先不做。

### D59 卡组攻略卡按需注入：把「赢法」交给本地模型（2026-12-11）

- **问题**：D57/D58 把牌面效果喂准了，但 3B/7B 仍不知道「这套牌靠什么赢」。真机里拿到皎洁月光就随手打，不会留给后面的伤害法术。盘面层（姿态）与牌面层（效果）都回答不了卡组层的问题。
- **为什么不塞进 aiCoach**：`aiCoach.js` 已 17.7KB，攻略卡的变更频率（按卡组增改）与守门/预算/压缩阶梯完全不同；混进去下一次加卡组就要动 Prompt 引擎。
- **结构**：`src/core/deckPlaybook.js`（零 Electron）两个出口：`loadPlaybooks(filePath)` 外层注入路径，缺文件/坏 JSON/结构不对都回 `[]`；`resolvePlaybookHints(playbooks, context)` 纯函数。
- **命中**：`keywords` 命中卡组名或原型任一，`class` 给了且两边都认得时必须一致；`keywords` 空时只允许职业唯一命中，防止兜底卡命中所有卡组。不做反向包含（「德」不许命中「法强德」）。
- **按需**：最多 2 条，优先级 `comboLocks` > `matchups` > `winCondition`。配合锁只有 `hand` 真有 `cards` 中任一张才触发（牌名或 `cardId`，认 `CORE_` 前缀）；一次只取第一条锁，避免两条提示讲同一个配合。对阵按对手职业 ENUM / 中文 / 原型名找，找不到落 `DEFAULT`。整行硬顶 90 字。
- **发现侧**：`mode:"discover"` 只回 `winCondition` 一句 ≤35 字，不带配合锁、不带对阵——D57 已经证明三选一里复读预警会让 7B 硬套「保命防横扫」。
- **装配**：`main.js` 只注入 `data/playbooks.json` 的绝对路径；resolver 收进 `src/main/playbookHint.js`（否则 main 19.8KB 再加就破 20KB）；出牌（`trackerPush`）与发现（`parserEvents`）共用同一个 resolver，`coachController` 状态机一行没改。
- **预算**：出牌侧插 1 行在姿态之后、steps 规则之前，纳入 1200 硬预算；超预算先删攻略、再删习惯锚点，且从 `header` 变量本身删——压缩阶梯复用同一个 header，不会把丢掉的行加回来。
- **示例数据**：`data/playbooks.json`（2.3KB）内置月光德 / 控场法两份，顶部 `_说明` 与 `_字段规范` 就是字段注释（JSON 不支持注释），照格式加卡组即可，零配置启动生效。
- **测试第 32 节（12.3KB）**：加载三种失败回退、卡组/职业命中与未命中、手牌配合锁精确触发、`CORE_` 前缀、对阵 ENUM/中文/原型/DEFAULT、90 与 35 字硬顶、双 Prompt 注入、1200 预算让位、resolver 装配。
- **被否**：
  - 把攻略写死进 Prompt 模板 —— 每加一套卡组都要改引擎，且不管当前卡组是什么都喂同一段。
  - 一次把 `winCondition` + 全部 `comboLocks` + 全部 `matchups` 都塞进去 —— 轻松过 200 字，7B 后半段直接丢，还容易把三条互相矛盾的提示拼成一句。
  - 配合锁只判 `cardId` —— 手上经常只有牌名（尤其衍生牌），会静默漏触发。
  - 对手职业只认 `opp.classZh` —— `choice:start` 时对手职业可能只体现在原型名里，原型兜底必需。
  - 攻略行放在 header 最前面 —— 姿态才是这一回合的第一优先级，攻略排在它前面会让 7B 拿「赢法」盖过「这回合要保血」。

### D60 英雄技能末位兜底：修「01 技能 → 02 随从」的错序（2026-12-11）

- **问题**：真机建议 `01 英雄技能 → 02 打出 纳拉雷克斯，龙群先锋`，理由编成「先激活纳拉雷克斯」。纳拉雷克斯（EDR_844，7 费）效果是「每回合第一张龙牌(1)费」——7B 把「第一张」脑补成要先激活，与技能凑在一起。
- **真因两条**：① 本地 `playAdvisor` 技能基础分 0.6，配合 `totalScore = curMana*3.0` 的打满奖励，技能被当等价手牌凑费入选；② `aiCoach` steps 规则只有「非补刀或空过不要硬点英雄技能」，**没约束技能的位置**，模型于是把技能排到 01 位。**本地方案实测一直是随从在前**——错序出在 LLM 侧，但打分侧也给了它错误的示范。
- **修法一 · 打分**：`HERO_POWER_BASE_SCORE` 0.6 → 0.35，远低于最低手牌 1.5；补刀/斩杀边缘的高分（4.0 / 2.2）不变。
- **修法二 · 末位兜底闸**：`searchBestCombo` 的 dfs 里，普通技能（分值等于 BASE 且非抽牌/配合）在「还有 `cost <= remMana` 的手牌、且 chosen 里还没有任何手牌」时 `continue`。先把手牌组合摆出来，技能只填剩余费用。补刀/斩杀或抽牌类技能例外——对应 Prompt 里的「除非抽牌或补刀」。无手牌 / 高费打不起时技能照常兜底。
- **修法三 · 排序收口**：三处重复的 `sort((a,b)=>Number(a.isHeroPower)-Number(b.isHeroPower)||a.cost-b.cost)` 收进 `sortPlayActions`：① 抽牌/配合技能（`FRONT_LOADED_HP_RE` = 生命分流 / 抽牌 / 过牌 / 法力 / 水晶 / 激活 / 充能）前置；② 普通技能强制末位；③ 同组手牌按费用升序。`isHeroPower` 档位优先于 `cost`，费用升序再也顶不上 01 位。
- **修法四 · Prompt**：steps 规则把「非补刀或空过不要硬点英雄技能」换成「普通英雄技能默认仅作余费兜底并排在出牌之后，除非需要抽牌或补刀解场」——**改字不新增行**，不挤占 1200 预算。
- **测试第 33 节（9.7KB）**：基础分低于手牌、抽牌前置/普通后置、9 费 7 费随从+技能时随从在 01（steps 与 plan.plays 双验证）、有可出手牌时优先出牌不打技能、空手/高费打不起时兜底、补刀技能不被闸误杀、Prompt 位置硬约束且仍在 1200 内。
- **被否**：
  - 直接把 `curMana*3.0` 的打满奖励去掉 —— 那会连正常的「余费填技能」一起废掉，9 费场景会白剩 2 费；问题在技能的**档位与顺序**，不在打满奖励本身。
  - 把所有技能一律后置 —— 术士「生命分流」必须先抽再花，后置会让后续手牌算不准；抽牌/配合类必须留前置通道。
  - 在 `coachSteps.sanitizeCoachSteps` 里强制重排技能到末尾 —— 那是展示层文本清洗，不掌握「抽牌/补刀」语义，会把合法的前置技能 cut 掉；顺序约束放在 Prompt 源头。
  - 新增一行 Prompt 规则 —— 1200 是常规局面的硬预算，第 32 节临界夹具本来贴着线；改成替换旧句，字数净增靠夹具手牌 7→6 消化。
  - 在 reason 里做关键词过滤「先激活」 —— 治标；错的是步骤顺序，改理由不如改 Prompt 与打分。

### D61 回合内实时重算：解除整回合锁，改「局面签名 + 防抖」（2026-12-11；D62 收尾时迁入）

- **问题**：教练卡整回合只算一次。`coachController.onBoardUpdate` 里的 `turnKey === _lastTurnKey` 把回合内所有更新挡掉，玩家打牌 / 偏离原计划 / 随从交换死亡召唤后，卡片停在过时建议上。本地 18b 节旧断言甚至写死「普通打牌不得触发」。
- **为什么不直接去掉锁**：去掉后每条日志事件都会发一次请求（一次打牌引发手牌/法力/场面多条事件），本地 7B 会被打爆；且旧请求与被取消的新请求并发时，晚到的 cancelled 会踩状态。所以要「签名 + 防抖 + 令牌」三件套一起上。
- **signature（core/midturnReplan.js）**：`buildMidturnSignature` 覆盖剩余法力 / 手牌 `cardId:cost`（稳定排序，换位置不算新动作）/ 双方随从 id:atk/hp/rem/嘲讽 / 英雄技能 ready+cost；刻意**不含 turn** —— 换回合首帧由 controller 的 `turnChanged` 分支负责，签名只回答「同回合内可行动局面是否变了」。
- **守门**：`hasPlayableAction` = 有 `cost <= avail` 的手牌 ∨ 技能 ready 且费用够 ∨ 有 `rem>0` 的可攻击随从。0 费牌在 0 费时仍算可打（免费动作），术士 1 费技能同理。三者皆无 → `skipped/no_action`，不刷模型。
- **触发**：`_lastTurnKey` 退役为 `_lastMidturnSig`。签名变 → `midturnDelayMs`（默认 700ms，未注入时取 `handDelayMs`）防抖，连续事件合并；换回合首帧走 `autoDelayMs`（600ms）。防抖到期若 `_state.status === "loading"` 先 `cancelInFlight()`，再 `_execute`。D56 `_runToken` 保证被取消的旧请求即使晚到也不踩新状态。
- **发现让路**：发现三选一活跃（`_activeDiscover || _discoverState`）时暂缓出牌重算，只置 `_pendingReplan`；`onDiscoverEnd` 消费它、按 `_latestCtx` 最新手牌补一次（仍走 700ms 防抖 + silent）。
- **无感刷新**：回合内重算用 `silent` —— 不推 loading 空壳，保留上一条 ready 的 steps/pick/reason，只加 `refreshing:true`；`trackerCoach.js` 在 ready 分支显示「更新中…」小标，且 `refreshing` 不进 `flashKey`（卡片不重闪）。换回合首帧仍推 loading 显示「思考中」。
- **测试第 34 节（11.5KB）**：签名四要素与牌序无关、守门三类（有牌/无操作/可攻击随从/0费牌）、同回合打牌与偏离计划触发、连续事件合并为单次、无操作跳过、发现期间不抢跑且结束后补算、旧请求取消不留 loading。同步反转 18b「普通打牌不触发」断言、给 19 节抢占竞态夹具补一张可打牌。
- **被否**：
  - 直接删掉 `_lastTurnKey` 不加防抖 —— 一次打牌引发多条事件会发多次请求，本地 7B 扛不住。
  - 签名里带 turn —— 换回合与回合内混成一个信号，无法区分「首帧 loading」和「重算 silent」两种体验。
  - 手牌签名用原始顺序 —— 炉石手牌换位置不算新动作，会误触发；改稳定排序。
  - `hasPlayableAction` 只看手牌 —— 场上可攻击随从也是可用操作（要不要换怪仍需教练判断），漏掉会在优势场面白跳过。
  - 无感刷新时清空 steps 显示「思考中」—— 正是本次要治的闪烁症状；改成保留旧建议 + 轻提示。
  - 新增独立 midturn 防抖 timer —— 与现有 `_debounceTimer` 复用即可，多一个 timer 就多一处清理/竞态面。

### D62 本地 Firestone 抽到/发现胜率增益接入（2026-12-12）

- **问题**：Firestone 单卡统计（`抽到胜率(%)` / `抽到胜率增益(%)` / `发现胜率(%)` / `胜率增益(%)`）早已随 `mulligan_data.js` 落进 `state.dataClient.decks`，但 `playAdvisor` 一点不吃，`discoverCoach` 只读了发现胜率、把增益丢了。7B 于是只看牌面，不知道这张牌在本卡组抽到后到底赢不赢。
- **为什么不直接加权主分**：`curMana*3.0` 的节奏分与斩杀/解场分差远大于统计波动；把百分比直接塞进 `scoreComboItem` 会让「高胜率牌」压过明显该先做的解场或该守的 D60 技能末位闸。所以统计只做近分决策的 tie-break。
- **归一化**：`slotAdvisor.buildDeckCardStatsIndex(deck)` 从 `先后手留牌` 取单卡行，先/后手按 `抽到次数` 加权合并（缺一方取另一方），`CORE_` 前缀归一；合并后 `< 30` 次视为无统计。输出 `{ drawnGames, drawnWr, drawnImpact, mulliganWr, mulliganImpact }`。`rendererState` 按卡组对象身份缓存，100ms 推送不重算；零请求、零读盘。
- **有界 tie-break**：`cardStatsTieBreak` 把 `drawnImpact` 按 0.04/pp 换算并限幅到 `[-0.3, +0.4]`；`searchBestCombo` 只在 `|分差| <= 0.5` 时让统计说话，英雄技能直接不查表。斩杀、补刀、解场与 D60 末位兜底闸保持原样。
- **极简标签**：`|drawnImpact| >= 2.0%` 才在步骤与 `plan.plays[].statNote` 附 `+5.7%抽到` / `-3.2%抽到`（≤8 字）。它走 `tactical.steps` 进 Prompt 的【备选】，仍守 1200 字预算，超预算先丢攻略/习惯，姿态与 steps 规则不让位。
- **发现侧**：`lookupDeckDiscoverRate` 补读 `胜率增益(%)`，沿用 `slotAdvisor.DISCOVER_IMPACT_MIN_N = 300` 门槛；`enrichDiscoverCandidates` 把 `(发现57%)` 升级为 `(发现57% +2.3%)`，负号照实，60 字效果上限与 1000 字发现 Prompt 预算不变。
- **测试第 35 节**：先后手加权与 `CORE_` 归一、小样本过滤、限幅与近分选高增益、D60 末位闸/补刀不被统计破坏、高/低增益标签、发现正负增益与 200 次低样本、1200 预算守卫。
- **被否**：
  - 把 `drawnImpact` 直接乘系数加进 `scoreComboItem` —— 会越过斩杀/解场分差，属于「统计压过场面」，不可接受。
  - 让英雄技能也吃单卡统计 —— 技能没有 `抽到次数` 语义，且 D60 刚把普通技能压成兜底，不能开这个口。
  - 把整张统计表或 Top-N 列表塞进 Prompt —— 7B 会复读数字，1200 预算也会被吃光。
  - 在 `playAdvisor` 里直接读 `mulligan_data.js` —— 破坏 core 的依赖注入边界；数据已经在 `state.dataClient.decks`，上层透传即可。
  - 发现增益沿用 30 次门槛 —— 30 次的增益纯噪声；胜率可看 100 次，增益必须 300 次。
