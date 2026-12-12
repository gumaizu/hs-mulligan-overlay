决策台账归档 12：D52 / D74–D76 明细（2026-12-12）

> 承接 [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)（D70–D72）。
> 主卷写入 D75 前按十进制口径检查：14,808B + D75 约 4.7KB 会破 16KB，故把最早已完结的 D52 整段迁入本卷（约 3.7KB）；写完后主卷 16,463B 仍超 16KB，再把 D74 整段迁入。D76 写完后主卷 17,472B 再破 16KB，D75 整段迁入本卷（约 4.8KB）；D77 写完后主卷 17,720B 又破 16KB，D76 整段迁入本卷（约 4.5KB）。
> D72 只是主卷里的指针，全文早在 `archive-11`，本卷不重复收录。结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D52 core 层清债：偏差报表聚合 / 出牌候选池（2026-12-11）

- **问题**：`deviationTracker.js` 22,092B、`playAdvisor.js` 19,409B，两个都在 `LEGACY_OVERSIZE` 豁免里。前者把「落库 / 状态机 / 报表聚合」混在一个类里，后者 325 行的 `planTurnPlay` 前 125 行全是「准备搜索输入」。D51 已把 `main.js` 移出豁免，这两个是最后的代码债（剩 `app.js` / `styles.css` 属渲染层，另案）。
- **方案**：`deviationReport.js`（5.8KB）只导出 `buildDeviationReport(records)` 等纯函数，`getReport()` 缩成一句；`planInputs.js`（7.0KB）导出 `buildPlanInputs(boardState, opts)`，把候选池构造整块搬走。
- **为什么按这条线切**：候选池「加一张牌就要改」，搜索选优「改口径才动」——两者变更频率差一个量级。混在一个函数里，每次加牌都得在 325 行里翻，且改动面覆盖到搜索逻辑，测试也跟着变脏。
- **搬家的第一原则是不改口径**：`deviationRate` 仍只算四类客观错，「留法力」仍只走 winrate 分组；`planTurnPlay` 的候选顺序（币/激活先当费用来源 → 任务牌单拎 → 费用未知跳过 → 技能追加在末尾）逐条保持原序。测试第 24 节的第 9 组专门钉这件事：`DeviationTracker.getReport()` 必须与 `buildDeviationReport(records)` 的 `JSON.stringify` **逐字节一致**。
- **验收**：`deviationTracker.js` 22,092 → **17,375B**、`playAdvisor.js` 19,409 → **14,470B**；`LEGACY_OVERSIZE` 从 3 项降到 2 项（只剩 `app.js` 45.6KB / `styles.css` 22.0KB）。
- **测试**：新增第 `24` 节（13.6KB）。报表 9 组（空样本给 null 而不是 0% / 偏差率不含留法力 / 两侧样本门槛 / topMissed 排序 / byTurn 上限 / recent 裁剪 / 脏数据 / 与 tracker 一致），候选池 9 组（币与激活 / 任务 / 未知费用 / 空位 / 技能 / 存活敌人 / 地标 / 端到端）。
- **踩到的坑**：
  - `buildDeviationReport` 主循环跳过了 falsy 记录，但 `recent` 用 `[...list].sort()` 排**原始数组**，null 照样进比较器 → `Cannot read properties of null (reading 'timestamp')`。修法是在入口统一 `.filter(Boolean)`，而不是给比较器加兜底。**同一个函数里「跳过脏数据」的逻辑只许有一处**，否则两处口径迟早分叉。
  - 两处断言本身写错了：脏数据组期望 `games === 2`（实际只有 1 条有效记录）、期望 `deviationRate === 0`（与第 1 组「无评估回合必须是 null」自相矛盾）；地标组夹具没给 `durability`，`calcDurability` 返回 0 于是全被跳过。**断言写错时先怀疑断言**——这三处都是测试的错，代码一直是对的。
- **被否**：
  - 把 `deviationReport` 做成 `DeviationTracker` 的方法集合（`this.buildReport()`）——那样仍然要 new 一个 tracker 才能测报表，边界问题原样保留。
  - 让 `planInputs` 顺手把「搜索后的选优」也包进去——那就成了换个名字的 `playAdvisor`，且会把变更频率高的部分和低的部分重新缝在一起。
  - 给 `recent` 的排序加 `(a && a.timestamp)` 兜底——治标：下一次有人写第二个 `[...list]` 又会踩同一个坑。

### D74 记牌窗「复盘最近对局」：离线复盘一键入口（2026-12-12）

- **问题**：D66–D68 做好的离线复盘只有一条入口——`npm run audit:replay`。它要求玩家开终端、记得加路径参数，对「刚打完一局想知道哪里打错」的即时需求完全不成立；而复盘本身是纯本地读盘 + 纯函数判定，零网络零模型，天生适合放在战绩页上。
- **取舍**：在战绩页顶部加一颗按钮，主进程新增 `panel:audit-replay` 通道，内部走 `core/replayAuditScan`（D74 新抽的扫描层）→ `core/replayAuditor`。**不新建窗口、不发请求、不调 Ollama**；扫描目录取当前 `watcherStatus` / `logsLocator` / `configStore.customLogsDir`，现算不缓存（玩家刚换目录就该扫新目录）。
- **为什么抽 `replayAuditScan.js`**：扫描与多文件汇总原本只长在 CLI 里。要让按钮和 CLI 数字一致，只能共用同一份实现——各写一份迟早会漂（一边按 mtime 排序、一边按 readdir 自然序，出来的「最近对局」根本不是同一批）。现在 CLI 只剩参数解析与打印，`--json` 的字段名保持不变（对外契约）。
- **按 mtime 从新到旧 + 最多 12 个文件**：入口叫「复盘最近对局」，拿到最新日志才算成立；Power.log 动辄几十 MB，全扫会让按钮点下去像卡死。CLI 也吃同一顺序（以前是 readdir 自然序，纯属偶然）。
- **三种失败态都返回结构化提示，不抛**：`no-logs`（没找到 Power.log）/ `no-turns`（日志里没有可识别回合）/ `error`（读盘异常）。`ipcHandlers` 里再包一层 try/catch，连「主进程没装配复盘模块」都收成 `unavailable`——渲染层永远拿到同一形状的对象，不会出现「点了没反应」。
- **UI 落在 `auditView.js`**（不是塞进 `statsView.js`）：只负责加载态 → 一行摘要 + Top 错题列表 + 收起/展开。摘要行照 `formatReport()` 的措辞（`复盘：N 局 / M 个我方回合 · 漏斩杀 a · 顺序可优化 b · 路线分歧 c`），无错题时给「未发现高价值复盘点，本批回合打得干净。」——与命令行逐字一致。
- **防 20KB**：`trackerPanels.js` 只加接线（点击 → `api.auditReplay()` → `audit.renderResult()`），9,416 → 10,227B；`tracker.js` 一字未动（16,110B）。样式进 `tracker-panels.css`（+1,883B，第 27 节基线登记 24,909 → 26,792）。
- **测试**：22 节通道 17 → 18 条，加四分支（空目录 / 无错题 / 有错题 / 抛错与未装配）；39 节加扫描层（mtime 排序、单文件汇总与 `scanReplayLogs` 口径一致、`no-logs` / `no-turns`、`maxFiles`、冒烟模式不碰真实目录）；新增 25b 节专测 `auditView`（加载清旧结果 / 空态提示 / 摘要与错题列表 / 收起展开不丢内容）。冒烟在战绩页点按钮，断言有中文反馈且按钮恢复可点。
- **验收**：`replay:test` 39 节全过（新增 25b）；`smoke` PASS（`Audit replay (没有找到 Power.log…)`——冒烟不碰真实机器，走的是空态分支）；`check:size` 165 文件 0 豁免。
- **被否**：
  - 直接在渲染层 require core 模块扫盘 —— 渲染进程没有 fs 权限（`contextIsolation` + CSP），也违反「渲染层不碰 IO」的分层。
  - 让按钮跑 `child_process` 调 CLI —— 多一个进程、多一份超时与编码问题，且 CLI 是给人看的，不该被 UI 复用。
  - 每次点击都重建卡表索引 —— 几十毫秒 × 每次点击，纯浪费；改成整进程懒加载一次。
  - 扫全部历史日志（不设上限）—— 「最近对局」的语义就不对，还会让按钮从「点一下」变成「等十秒」。
  - 把结果渲染塞进 `statsView.js` —— 那个文件已经在管 KPI / 分组 / 最近对局三块，再塞复盘会让它变成第二个 `tracker.js`。

### D75 高分段 AI 教练地基：零手写卡组画像 / 攻防定位 / 跨职业发现打分（2026-12-12）

- **问题**：教练的宏观层一直是手写词表——速度靠 `inferDeckStyle` 猜卡组名，发现三选一只看「本卡组发现牌胜率」，跨职业牌一律 `无统计`。高分段对局里，同一张牌在不同局势下的价值差一个量级（4 费烈焰风暴在 10 血是救命牌、在 30 血对空场是废牌），静态胜率给不出这个结论。
- **方案**：新增三个纯 Node 模块，全部只吃本地数据：
  - `cardRoleTagger.js`：用 `cardTextIndex` 的文本 + 费用 + 类型实时打 7 个标签（`FACE_DMG` / `AOE` / `REMOVAL` / `SURVIVE` / `TAUNT` / `VALUE_CHAIN` / `CHEAP_SPELL`），支持多标签；「抉择」牌标 `chooseOne` 并拆分支。
  - `deckProfile.js`：卡组代码 + dbf 映射画曲线（缺代码退回 `先后手留牌`），按「≤2 费占比 / 平均费用 / 6+ 费占比 / 原型词」判 `aggro` / `tempo` / `combo` / `control`；Top 核心牌按「起手增益 > 高费终结 > 引擎」自动排。`playbooks.json` 的 `speed` / `coreCards` 只是可选覆盖层，没有也照跑。
  - `discoverScorer.js`：四档局势权重（危急防守 / 叫杀抢血 / 控场资源 / 均势过渡）+ 多标签衰减 `W1 + 0.35*W2 + min(5, 其余)` + 任务协同 +20 + 死亡威胁校验 + 手牌时效修正 + 三条硬红线。
- **攻防定位（Who's the Beatdown）**：`tacticalPosture.deriveBeatdown` 用速度矩阵（±2）+ 血量差 / 场面差 / 手牌差（各 ±1）定调 `aggressor` / `defender` / `even`，分差不到 ±2 一律均势；`buildBeatdownLine` 产出「【定位】我方进攻方，优先抢节奏施压」，由 `coachController` 算好、`aiCoach` 放在 Prompt 最顶部（人设之后、战术定调之前）。
- **发现打分口径**：
  - 危急防守 = 血 ≤12 / 对面场攻 ≥ 半血 / 对面 ≥3 随从 / 明面伤害（场攻 + 英雄技能）≥ 我方血甲；
  - 叫杀 = 对面 ≤15 血或我方进攻方；控场 = 我方防守方且场面安全；其余均势；
  - 死亡威胁下 `SURVIVE` 只对「回血/叠甲量 ≥ 距斩杀线缺口」或免疫/全冻保留权重，小回血连时效分也不给；
  - 时效只在「手牌缺适费牌」时给：当回合可用 +20、下回合适费 +15；危急/叫杀下当回合可用的 AOE/SURVIVE/TAUNT/FACE_DMG 例外 +35；
  - 卡手 `cost > nextMax+2` 扣 20（控场除外）；红线：直伤 ≥ 敌血且当回合可用 → 999「直伤斩杀」、手牌 ≥9 抽牌/多衍生 -30、对面空场纯解 -15。
- **为什么不用模型打分**：三选一只有 120ms 窗口，7B 单次延迟 4~6s；纯规则能在本地立刻给出可解释结论，模型只负责措辞与例外微调。规则错了能单测钉住，模型错了只能看运气。
- **踩到的坑**：
  - `estimateBurn` 的 `cardTextIndex` 取法只认 `{text}` 对象，而生产传的是 `Map<id, string>`，直伤估算一直静默为 0；D75 顺手兼容两种形态（旧测试桩不变）。
  - 「先后手留牌」是同一套牌的两个视角，直接相加会把 10 张牌算成 20 张；改成先手打底、后手只补缺。
  - 假保命牌会被「时效例外 +35」救回来：死亡威胁下先把 `SURVIVE` 权重归零还不够，时效加分也必须一起掐掉。
  - 空场纯 AOE 会被红线③扣 15，写权重测试时必须给对面留随从，否则测的是「空场惩罚」而不是权重排序。
  - 中文抽牌量词是「一张/两张」不是数字，`\d` 正则全部漏匹配；`抽\s*(?:\d+|[一二两三四五六七八九十])?\s*张牌` 才吃得住真实牌面。
- **测试**：新增 40（画像 / 速度 / 核心牌 / 攻防定位 / `estimateBurn` 兼容）、41（七标签 / 抉择分支 / 多标签）、42（四档局势 / 衰减 / 抉择单分支 / 任务协同 / 死亡威胁 / 时效 / 卡手 / 三条红线 / 跨职业 / 贴牌条 / Prompt 顶部注入）三节。
- **验收**：`replay:test` 42 节全过；`smoke` PASS；`check:size` 172 文件全 ≤20,000B、豁免 0。主卷按十进制口径先归档 D52 至 `archive-12`（14,808 → 11,453B），再写入本条。
- **被否**：
  - 给每个职业写一份发现权重表 —— 又回到手写卡表，新卡/新职业一进就过期；标签 + 局势权重与职业无关。
  - 用 LLM 给三选一打分 —— 120ms 窗口等不起，且同一手牌两次打分可能不一样，玩家没法信任。
  - 直接改 `发现牌胜率` 的排序 —— 静态胜率是「这张牌被选到时赢了多少」，与「现在这张牌能不能救命」不是一个问题，混在一起会把两个口径都弄脏。
  - 把攻防定位做成第二个 `tactical` 字段推给渲染层 —— 本轮只服务 Prompt；没有 UI 需求就不新增窗口状态（D73 的面板唯一入口不变）。

### D76 高分段 AI 教练读牌：对手手牌留存与核心组件/返场预警（2026-12-12）

- **问题**：D75 解决了「我是谁、该攻还是该守」，但教练仍然看不见**对面手里捏着什么**。记牌窗只知道手牌张数，不知道那几张是刚抽的还是一直没打的——高分段最关键的一条信息恰恰是「他 T3 就留着的烈焰风暴，到现在还没出」。7B 更是完全靠脑补，常把「对面 5 张手牌」直接写成「对面手里有解」。
- **方案**：留存元数据与读牌拆成两层，都不碰渲染层：
  - `handRetention.js`（纯函数）：`readEntityRetention` 从 parser 实体读 `enteredTurn` / `fromMulligan` / `isCreated` / `createdBy`；`retentionOf` 补实时 `turnsInHand`；`syncHandRetention` **每帧按「当前还在 HAND 的实体」重建表**；`summarizeHandRetention` 出摘要（张数 / 起手 / 衍生 / 长捏 / 最长留存）。
  - `cardRowBuilder.buildOpponentHand` 新增 `currentTurn` / `retention` 入参，槽位追加 `enteredTurn` / `turnsInHand` / `fromMulligan` / `createdBy` / `cost`（渲染层不读，零 UI 改动）。
  - `trackerEngine` 维护 `this._oppHandRetention`，快照 `opponent.handRetention` 暴露摘要；`phase !== "IN_GAME"` 时连表一起清空。
  - `handReadAdvisor.js`（纯 Node）产 `{ alerts, expectBoardThreat, expectAoeThreat, summaryLine }`，最多 2 条。
- **触发口径**（宁可漏报，绝不误报）：
  - ① 长捏核心/返场牌：非衍生、非幸运币、`turnsInHand >= 4`，且命中「群解 / 资源引擎（≥4 费）/ 6 费起高费牌 / 对手画像 Top 核心牌」之一。分数 = 基础 10 + 核心 8 + 起手 6 + 群解 6 + 到费 8 + 留存溢出（上限 4）；**到费 = 费用正好等于 `nextMana(snap,"opp")` 或它 -1**，那才是「下回合真能打出来」。
  - ② 多张死捏：`>= 2` 张非衍生牌各捏 ≥4 回合，且对手速度是 `combo` / `control`——快攻对手长捏低费牌是卡手，不报。
  - ③ 原型未识别：认不出牌组就只给一句保守预警（「N 张牌捏了 4 回合以上，按随时返场准备」），**且不开返场豁免**——认不出就别假装知道。
  - 没有长捏牌时完全静默：`alerts = []`、`summaryLine = ""`，Prompt 里不留空行。
- **两处消费**：`aiCoach.buildCoachPrompt` 新增 `handReadLine`，插在 `【定位】` 之后、战术定调之前（`【读牌】…`）；`discoverScorer.scoreDiscoverOptions` 新增 `expectBoardThreat`，命中时**豁免红线③「对面空场纯解 -15」**——对面手里揣着群解，那张解牌正是为下回合准备的。`slotAdvisor` / `windowRestore` 把整份 `trackerSnapshot` 透传给发现侧。
- **为什么不用事件订阅做清理**：出牌 / 弃牌 / 洗回 / 重开都会改 `zone`，订阅要覆盖四类事件还得防漏；每帧按「当前 HAND 集合」重建是同一件事的幂等写法，天然不会残留幽灵条目。
- **踩到的坑**：
  - `lookupCardMeta` 的 `numericCost` 用 999 当「未知」哨兵（排序用），直接透出去会让读牌把未知费用当 999 费；`buildOpponentHand` 里必须 `numericCost < 999 ? numericCost : null`。
  - `summarizeHandRetention` 的 `longHeld` 把衍生牌也算进去，而读牌的 ① 要求「非衍生」——两边口径不同，读牌自己按手牌数组过滤，不复用摘要做判定。
  - 快照的 `boardSnapshot` 依赖 `trackerSnapshot` 自身，`windowRestore` 又先于 `trackerPush` 装配：读牌只能吃闭包延迟求值的那份快照，不能提前取。
  - 发现侧 `recommendScore` 只挂在**被推荐的那个槽位**上，其余槽位恒为 0；测豁免效果必须让那张牌真的被推荐，否则测的是 `bestIndex`。
- **测试**：新增 43 节（留存元数据 / 清理与摘要 / 快照透传与重置 / 已知原型命中 / 未知原型保守 / 组合技死捏 / 静默 / Prompt 顺序与字数 / 豁免扣分 / 贴牌条透传）。
- **验收**：`replay:test` 43 节全过；`smoke` PASS；`check:size` 176 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 把 `turnsInHand` 直接渲染到对手手牌槽位 —— 记牌窗 5 个槽位宽度固定，多一个数字就要重排版式；本轮先只喂 Prompt 与打分（D1 信息克制）。
  - 用「手牌张数 > 4」当返场信号 —— 张数多只是没打，快攻 5 张手牌常常是卡手；留存回合才区分「捏着」与「刚抽到」。
  - 让 7B 自己从手牌张数推「他可能有解」 —— 这正是 D76 要掐掉的脑补；本地能给的结构化结论不该交给模型猜。
